import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { ToolFailure } from './tool-failure.ts'

// Uses `adb -d` for USB by default because boards without a USB serial number cannot be addressed with `adb -s`.
export type DeviceTarget =
  { kind: 'usb' } | { kind: 'emulator' } | { kind: 'serial'; serial: string }

export type Adb = { executable: string; target: DeviceTarget; env: NodeJS.ProcessEnv }

export type AdbResult = { status: number | null; stdout: string; stderr: string }

export type AndroidApp = { packageName: string; activity: string }

const INSTALL_ATTEMPTS = 4
const START_TIMEOUT_MS = 10_000
const END_GRACE_MS = 3000
const WAIT_FOR_DEVICE_MS = 120_000

export function deviceTargetFromArgument(argument: string): DeviceTarget {
  if (argument === 'usb') return { kind: 'usb' }
  if (argument === 'emulator') return { kind: 'emulator' }
  return { kind: 'serial', serial: argument }
}

export function adbDeviceArguments(target: DeviceTarget): string[] {
  switch (target.kind) {
    case 'usb':
      return ['-d']
    case 'emulator':
      return ['-e']
    case 'serial':
      return ['-s', target.serial]
    default: {
      const _exhaustive: never = target
      return _exhaustive
    }
  }
}

export async function findAdb(env: NodeJS.ProcessEnv, androidHome: string): Promise<string> {
  for (const folder of (env.PATH ?? '').split(delimiter)) {
    if (folder === '') continue
    const candidate = join(folder, 'adb')
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {}
  }
  return join(androidHome, 'platform-tools', 'adb')
}

function execAdb(adb: Adb, args: readonly string[], timeoutMs = 0): Promise<AdbResult> {
  return new Promise((resolve, reject) => {
    execFile(
      adb.executable,
      args,
      { env: adb.env, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : error.code
        // execFile sets error.code to a string (such as "ENOENT") on spawn failure, a number on non-zero exit, or undefined on signal.
        if (typeof code === 'string') {
          reject(new ToolFailure(`adb: can't run ${adb.executable}: ${error?.message}`))
          return
        }
        resolve({ status: code ?? null, stdout, stderr })
      },
    )
  })
}

export function runAdb(adb: Adb, args: readonly string[], timeoutMs = 0): Promise<AdbResult> {
  return execAdb(adb, [...adbDeviceArguments(adb.target), ...args], timeoutMs)
}

export async function runAdbChecked(adb: Adb, args: readonly string[]): Promise<AdbResult> {
  const result = await runAdb(adb, args)
  if (result.status !== 0) {
    throw new ToolFailure(
      `adb ${args.join(' ')} exited ${result.status}: ${(result.stdout + result.stderr).trim()}`,
    )
  }
  return result
}

export function readAdbBytes(adb: Adb, args: readonly string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      adb.executable,
      [...adbDeviceArguments(adb.target), ...args],
      { env: adb.env, encoding: 'buffer', maxBuffer: 1024 * 1024 * 1024 },
      (error, stdout) => {
        if (error !== null)
          reject(new ToolFailure(`adb ${args.join(' ')} failed: ${error.message}`))
        else resolve(stdout)
      },
    )
  })
}

/**
 * Installs `apk` with `adb install -r`, reconnecting on failure because Godot's Android export
 * restarts the adb server and briefly drops the device connection ("protocol fault").
 */
export async function installWithRetries(adb: Adb, apk: string): Promise<void> {
  let lastError = ''
  for (let attempt = 0; attempt < INSTALL_ATTEMPTS; attempt++) {
    await runAdb(adb, ['wait-for-device'], WAIT_FOR_DEVICE_MS)
    const result = await runAdb(adb, ['install', '-r', apk])
    if (result.status === 0) return
    lastError = (result.stdout + result.stderr).trim()
    await sleep(4000)
    await execAdb(adb, ['reconnect', 'offline'])
  }
  throw new ToolFailure(`adb could not install ${apk}: ${lastError}`)
}

export async function appPid(adb: Adb, packageName: string): Promise<string> {
  return (await runAdb(adb, ['shell', 'pidof', packageName])).stdout.trim()
}

/**
 * Force-stops any prior run, launches `app`, and streams `logcat -v raw --pid` lines sequentially
 * through `onLine`. Stops after `endLine` (plus END_GRACE_MS), app exit, or `timeoutSeconds`, and
 * always force-stops `app` on cleanup.
 */
export async function launchAndFollow(
  adb: Adb,
  app: AndroidApp,
  endLine: string,
  onLine: (line: string) => Promise<void> | void,
  timeoutSeconds = 900,
): Promise<string[]> {
  await runAdb(adb, ['shell', 'am', 'force-stop', app.packageName])
  await runAdb(adb, ['logcat', '-c'])
  await runAdbChecked(adb, ['shell', 'am', 'start', '-n', `${app.packageName}/${app.activity}`])
  let reader: ChildProcess | null = null
  try {
    let pid = ''
    const started = Date.now()
    while (pid === '' && Date.now() - started < START_TIMEOUT_MS) {
      pid = await appPid(adb, app.packageName)
      if (pid === '') await sleep(100)
    }
    if (pid === '') throw new ToolFailure(`${app.packageName} did not start on the device`)
    const logcat = spawn(
      adb.executable,
      [...adbDeviceArguments(adb.target), 'logcat', '-v', 'raw', `--pid=${pid}`],
      { env: adb.env, stdio: ['ignore', 'pipe', 'ignore'] },
    )
    reader = logcat
    const arriving: string[] = []
    let wake: (() => void) | null = null
    let pending = ''
    logcat.stdout.setEncoding('utf8')
    logcat.stdout.on('data', (chunk: string) => {
      pending += chunk
      let end = pending.indexOf('\n')
      while (end !== -1) {
        arriving.push(pending.slice(0, end).replace(/\r$/, ''))
        pending = pending.slice(end + 1)
        end = pending.indexOf('\n')
      }
      wake?.()
    })
    const lines: string[] = []
    let endedAt: number | null = null
    let exitedAt: number | null = null
    let checkedPidAt = 0
    const deadline = started + timeoutSeconds * 1000
    while (Date.now() < deadline) {
      if (arriving.length === 0) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 200)
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
        wake = null
      }
      for (const line of arriving.splice(0)) {
        lines.push(line)
        await onLine(line)
        if (endedAt === null && line.startsWith(endLine)) endedAt = Date.now()
      }
      const now = Date.now()
      if (endedAt !== null && now - endedAt >= END_GRACE_MS) break
      if (exitedAt !== null && now - exitedAt >= 1000) break
      if (exitedAt === null && now - checkedPidAt >= 1000) {
        checkedPidAt = now
        if ((await appPid(adb, app.packageName)) === '') exitedAt = now
      }
    }
    return lines
  } finally {
    if (reader !== null && reader.exitCode === null && reader.signalCode === null) {
      const exited = new Promise(resolve => reader?.on('exit', resolve))
      reader.kill('SIGKILL')
      await exited
    }
    await runAdb(adb, ['shell', 'am', 'force-stop', app.packageName])
  }
}
