// Exports the test project's debug APK once to build/intermediate/test-exports/android/
// (re-exporting only when input contents change) and patches per-run arguments into a signed copy's
// assets/_cl_ before installing on a device. Android export templates reject a scene path as an
// engine argument, so --scene passes --scene=res://... after `--` to test/launch.tscn.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, relative } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { debugKeystore } from '@besuperstellar/stellar-build/android'
import {
  type Adb,
  type AndroidApp,
  type DeviceTarget,
  deviceTargetFromArgument,
  findAdb,
  installWithRetries,
  launchAndFollow,
  readAdbBytes,
  runAdb,
  runAdbChecked,
} from '../../tools/adb.ts'
import {
  environmentWithJavaFirst,
  prepareGodotExportEnvironment,
  readAndroidToolchain,
} from '../../tools/android-environment.ts'
import { writeApkWithCommandLine } from '../../tools/apk-with-command-line.ts'
import { ToolFailure } from '../../tools/tool-failure.ts'
import {
  ADDON,
  ANDROID_PACKAGE,
  EXTENSION,
  hostLibrary,
  PRESET_NAMES,
  PROJECT,
} from '../export/export-presets.ts'
import { godot, runGodot, runInheriting } from '../export/godot-runs.ts'
import { descriptionOfResult, isPassing, runResultFromLines } from '../export/run-logs.ts'

const APP: AndroidApp = {
  packageName: ANDROID_PACKAGE,
  activity: 'com.godot.game.GodotAppLauncher',
}
const END_LINE = '[typescript-test] end'
const LISTENING = /Debugger listening on ws:\/\/127\.0\.0\.1:(\d+)(\/\S*)/
const ANDROID_LIBRARY = join(ADDON, 'bin', 'libtypescript.android.arm64.so')
const OUTPUT = join(EXTENSION, 'build', 'intermediate', 'test-exports', 'android')
export const EXPORTED_APK = join(OUTPUT, 'typescript-test.apk')
const EXPORTED_INPUTS = join(OUTPUT, 'typescript-test.inputs')
const RUN_APK = join(OUTPUT, 'typescript-test-run.apk')
const LISTENING_TIMEOUT_MS = 60_000
const LOG_END_TIMEOUT_MS = 10_000

export type Inspect = '' | 'inspect' | 'inspect-brk'

export type Session =
  { kind: 'none' } | { kind: 'while-running'; command: string } | { kind: 'until-interrupted' }

export type DeviceRun = {
  target: DeviceTarget
  scene: string
  inspect: Inspect
  /** Host TCP port for `adb forward`, or 0 to let adb pick an ephemeral port. */
  localPort: number
  session: Session
  pull: string[]
  pullTo: string
  userArguments: string[]
}

export type RunnerCommandLine =
  | { kind: 'help' }
  | { kind: 'wrong'; problem: string }
  | { kind: 'export-only' }
  | { kind: 'run'; run: DeviceRun }

export const USAGE =
  'usage: run-on-android-command.ts [-h] [--device DEVICE] [--scene SCENE] [--inspect | --inspect-brk]\n' +
  '                                 [--local-port LOCAL_PORT] [--while-running WHILE_RUNNING | --until-interrupted]\n' +
  '                                 [--pull FILE] [--pull-to FOLDER] [--export-only] [-- <user arguments>]'

export const HELP = `${USAGE}

Runs the test project on an Android device or the emulator: the suite, a benchmark, or a debugger session; or, with
--export-only, exports and checks its APK with no device.

options:
  -h, --help            show this help message and exit
  --device DEVICE       usb (the default), emulator, or a serial number
  --scene SCENE         a res:// scene; the project's main scene, the suite, by default
  --inspect
  --inspect-brk
  --local-port LOCAL_PORT
                        the port of this computer the inspector is forwarded to; a free one by default
  --while-running WHILE_RUNNING
                        a command run once the inspector is forwarded
  --until-interrupted   keep the inspector forwarded for an editor until Ctrl-C or the app quits
  --pull FILE           a file under the app's user:// to copy into --pull-to once the run has passed; repeatable
  --pull-to FOLDER      the folder --pull copies into
  --export-only         export the APK when stale and check it (checks/apk-typescript.mjs), with no device`

/** Splits `argv` at `--` before `parseArgs` so user arguments like `--scene` are not parsed as runner flags. */
export function readCommandLine(argv: readonly string[]): RunnerCommandLine {
  const separator = argv.indexOf('--')
  const options = separator === -1 ? [...argv] : argv.slice(0, separator)
  const userArguments = separator === -1 ? [] : argv.slice(separator + 1)
  let values: {
    help?: boolean
    device?: string
    scene?: string
    inspect?: boolean
    'inspect-brk'?: boolean
    'local-port'?: string
    'while-running'?: string
    'until-interrupted'?: boolean
    pull?: string[]
    'pull-to'?: string
    'export-only'?: boolean
  }
  try {
    ;({ values } = parseArgs({
      args: options,
      options: {
        help: { type: 'boolean', short: 'h' },
        device: { type: 'string' },
        scene: { type: 'string' },
        inspect: { type: 'boolean' },
        'inspect-brk': { type: 'boolean' },
        'local-port': { type: 'string' },
        'while-running': { type: 'string' },
        'until-interrupted': { type: 'boolean' },
        pull: { type: 'string', multiple: true },
        'pull-to': { type: 'string' },
        'export-only': { type: 'boolean' },
      },
      strict: true,
    }))
  } catch (error) {
    return { kind: 'wrong', problem: error instanceof Error ? error.message : String(error) }
  }
  if (values.help === true) return { kind: 'help' }
  const scene = values.scene ?? ''
  const whileRunning = values['while-running'] ?? ''
  const untilInterrupted = values['until-interrupted'] === true
  const pull = values.pull ?? []
  const pullTo = values['pull-to'] ?? ''
  if (values.inspect === true && values['inspect-brk'] === true) {
    return { kind: 'wrong', problem: 'argument --inspect-brk: not allowed with argument --inspect' }
  }
  if (whileRunning !== '' && untilInterrupted) {
    return {
      kind: 'wrong',
      problem: 'argument --until-interrupted: not allowed with argument --while-running',
    }
  }
  const localPortText = values['local-port'] ?? '0'
  if (!/^\d+$/.test(localPortText)) {
    return {
      kind: 'wrong',
      problem: `argument --local-port: invalid int value: '${localPortText}'`,
    }
  }
  if (values['export-only'] === true) {
    const runOptions = [
      ['--scene', scene !== ''],
      ['--inspect', values.inspect === true],
      ['--inspect-brk', values['inspect-brk'] === true],
      ['--while-running', whileRunning !== ''],
      ['--until-interrupted', untilInterrupted],
      ['--pull', pull.length > 0],
      ['arguments after --', userArguments.length > 0],
    ] as const
    const given = runOptions.filter(([, isGiven]) => isGiven).map(([name]) => name)
    if (given.length > 0) {
      return { kind: 'wrong', problem: `--export-only runs nothing: drop ${given.join(', ')}` }
    }
    return { kind: 'export-only' }
  }
  if (pull.length > 0 && pullTo === '') return { kind: 'wrong', problem: '--pull needs --pull-to' }
  const session: Session =
    whileRunning !== ''
      ? { kind: 'while-running', command: whileRunning }
      : untilInterrupted
        ? { kind: 'until-interrupted' }
        : { kind: 'none' }
  const inspect: Inspect =
    values['inspect-brk'] === true
      ? 'inspect-brk'
      : values.inspect === true || session.kind !== 'none'
        ? 'inspect'
        : ''
  return {
    kind: 'run',
    run: {
      target: deviceTargetFromArgument(values.device ?? 'usb'),
      scene,
      inspect,
      localPort: Number(localPortText),
      session,
      pull,
      pullTo,
      userArguments,
    },
  }
}

/** Builds arguments placed after `--` in `assets/_cl_`; passes port 0 for `--inspect`/`--inspect-brk` so V8 logs an ephemeral port. */
export function runUserArguments(
  scene: string,
  inspect: Inspect,
  userArguments: readonly string[],
): string[] {
  return [
    ...(scene === '' ? [] : [`--scene=${scene}`]),
    ...userArguments,
    ...(inspect === '' ? [] : [`--${inspect}=0`]),
  ]
}

/**
 * Builds `adb run-as` commands to check and read `user://<path>`; checks existence first because
 * `exec-out` mixes missing-file errors into stdout.
 */
export function userFileCommands(path: string): { exists: string[]; cat: string[] } {
  const devicePath = `files/${path}`
  return {
    exists: ['shell', 'run-as', ANDROID_PACKAGE, 'test', '-f', devicePath],
    cat: ['exec-out', 'run-as', ANDROID_PACKAGE, 'cat', devicePath],
  }
}

function comparePathParts(left: readonly string[], right: readonly string[]): number {
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const a = left[index] ?? ''
    const b = right[index] ?? ''
    if (a !== b) return a < b ? -1 : 1
  }
  return left.length - right.length
}

/**
 * Lists project files that affect an Android export, skipping .godot/, android/, __pycache__/, and
 * directory symlinks (such as test/addons/typescript, covered separately via library paths).
 */
async function digestedFiles(project: string, parts: readonly string[] = []): Promise<string[][]> {
  const files: string[][] = []
  for (const entry of await readdir(join(project, ...parts), { withFileTypes: true })) {
    const entryParts = [...parts, entry.name]
    if (parts.length === 0 && (entry.name === '.godot' || entry.name === 'android')) continue
    if (entry.name === '__pycache__') continue
    if (entry.isDirectory()) files.push(...(await digestedFiles(project, entryParts)))
    else if (entry.isFile()) files.push(entryParts)
    else if (entry.isSymbolicLink()) {
      const target = await stat(join(project, ...entryParts)).catch(() => null)
      if (target?.isFile() === true) files.push(entryParts)
    }
  }
  return files
}

/** Hashes library binaries and sorted project file contents (not mtimes, so no-op rewrites do not trigger a re-export). */
export async function inputsDigest(
  extension: string,
  project: string,
  libraries: readonly string[],
): Promise<string> {
  const digest = createHash('sha256')
  const files = (await digestedFiles(project)).sort(comparePathParts)
  for (const path of [...libraries, ...files.map(parts => join(project, ...parts))]) {
    digest.update(`${relative(extension, path)}\0`)
    digest.update(await readFile(path))
  }
  return digest.digest('hex')
}

function fromExtension(path: string): string {
  return relative(EXTENSION, path)
}

async function exportWhenStale(): Promise<void> {
  const digest = await inputsDigest(EXTENSION, PROJECT, [
    ANDROID_LIBRARY,
    hostLibrary(process.platform),
  ])
  const exported = await readFile(EXPORTED_INPUTS, 'utf8').catch(() => null)
  if (existsSync(EXPORTED_APK) && exported === digest) return
  await mkdir(OUTPUT, { recursive: true })
  console.log(`run-on-android: exporting ${fromExtension(EXPORTED_APK)}`)
  const env = await prepareGodotExportEnvironment(godot(), process.env)
  const imported = await runInheriting([join(PROJECT, 'import.sh')], { ...env, GODOT: godot() })
  if (imported !== 0) throw new ToolFailure(`run-on-android: test/import.sh exited ${imported}`)
  await rm(EXPORTED_APK, { force: true })
  // Wrap with checks/godot-export.mjs because Godot exits 0 even when the editor fails to load typescript.gdextension.
  await runGodot({
    command: [
      process.execPath,
      join(ADDON, 'checks', 'godot-export.mjs'),
      godot(),
      '--headless',
      '--path',
      PROJECT,
      '--export-debug',
      PRESET_NAMES.android,
      EXPORTED_APK,
    ],
    env,
    onLine: line => console.log(line),
    timeoutSeconds: null,
  })
  if (!existsSync(EXPORTED_APK)) {
    throw new ToolFailure('run-on-android: Godot wrote no APK; read its errors above')
  }
  await writeFile(EXPORTED_INPUTS, digest)
}

async function checkApk(): Promise<number> {
  const status = await runInheriting([
    process.execPath,
    join(ADDON, 'checks', 'apk-typescript.mjs'),
    EXPORTED_APK,
  ])
  console.log(`run-on-android: ${status === 0 ? 'checked' : 'FAILED the check of'} ${EXPORTED_APK}`)
  return status
}

async function pullUserFiles(adb: Adb, paths: readonly string[], folder: string): Promise<void> {
  if (paths.length === 0) return
  await mkdir(folder, { recursive: true })
  for (const path of paths) {
    const { exists, cat } = userFileCommands(path)
    if ((await runAdb(adb, exists)).status !== 0) {
      console.log(`run-on-android: no user://${path} on the device`)
      continue
    }
    await writeFile(join(folder, basename(path)), await readAdbBytes(adb, cat))
    console.log(`run-on-android: pulled user://${path} into ${folder}`)
  }
}

async function forwardInspector(adb: Adb, devicePort: string, localPort: number): Promise<string> {
  const result = await runAdbChecked(adb, ['forward', `tcp:${localPort}`, `tcp:${devicePort}`])
  // adb forward tcp:0 prints the allocated host port; explicit ports print nothing.
  return result.stdout.trim() || String(localPort)
}

export type StopSignal = 'SIGINT' | 'SIGTERM'

const STOP_SIGNALS: readonly StopSignal[] = ['SIGINT', 'SIGTERM']

/**
 * Intercepts SIGINT and SIGTERM until `stopListening()` so runOnAndroid can force-stop the device
 * app and remove adb forwards before exiting.
 */
function listenForStopSignals(): { received: Promise<StopSignal>; stopListening: () => void } {
  const listeners = new Map<StopSignal, () => void>()
  const received = new Promise<StopSignal>(resolve => {
    for (const signal of STOP_SIGNALS) listeners.set(signal, () => resolve(signal))
  })
  for (const [signal, listener] of listeners) process.on(signal, listener)
  return {
    received,
    stopListening: () => {
      for (const [signal, listener] of listeners) process.off(signal, listener)
    },
  }
}

/** Runs `command` in sh, forwarding the first stop signal to the child. */
function runShell(
  command: string,
  env: NodeJS.ProcessEnv,
  stopped: Promise<StopSignal>,
): Promise<number | StopSignal> {
  const child = spawn('/bin/sh', ['-c', command], { env, stdio: 'inherit' })
  return new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('exit', code => resolve(code ?? 1))
    stopped.then(signal => {
      child.kill(signal)
      resolve(signal)
    })
  })
}

/**
 * Exports when stale, then checks (`--export-only`) or runs on device. Returns an exit code, or the
 * StopSignal that interrupted the run after device cleanup (`--until-interrupted` returns 0 on
 * SIGINT).
 */
export async function runOnAndroid(
  commandLine: Extract<RunnerCommandLine, { kind: 'export-only' | 'run' }>,
): Promise<number | StopSignal> {
  const toolchain = await readAndroidToolchain(process.env)
  for (const library of [ANDROID_LIBRARY, hostLibrary(process.platform)]) {
    if (!existsSync(library)) {
      throw new ToolFailure(
        `run-on-android: no ${fromExtension(library)}; make PLATFORMS=android builds it`,
      )
    }
  }
  await exportWhenStale()
  if (commandLine.kind === 'export-only') return checkApk()
  const { run } = commandLine
  const commandArguments = await writeApkWithCommandLine({
    apk: EXPORTED_APK,
    out: RUN_APK,
    engineArguments: [],
    userArguments: runUserArguments(run.scene, run.inspect, run.userArguments),
    toolchain,
    keystore: debugKeystore(process.env, homedir()),
    env: process.env,
  })
  console.log(`run-on-android: ${commandArguments.join(' ')}`)
  const adbEnv = environmentWithJavaFirst(process.env, toolchain)
  const adb: Adb = {
    executable: await findAdb(adbEnv, toolchain.androidHome),
    target: run.target,
    env: adbEnv,
  }
  await installWithRetries(adb, RUN_APK)

  const forwarded: string[] = []
  let inspectorUrl = ''
  let heardListening = () => {}
  const listening = new Promise<void>(resolve => {
    heardListening = resolve
  })
  const onLine = async (line: string) => {
    console.log(line)
    const found = LISTENING.exec(line)
    if (found === null || inspectorUrl !== '') return
    const localPort = await forwardInspector(adb, found[1] ?? '', run.localPort)
    forwarded.push(localPort)
    inspectorUrl = `ws://127.0.0.1:${localPort}${found[2] ?? ''}`
    console.log(`run-on-android: the inspector is at ${inspectorUrl} (adb forward)`)
    heardListening()
  }

  const stopSignals = listenForStopSignals()
  const follower = launchAndFollow(adb, APP, END_LINE, onLine)
  try {
    if (run.session.kind === 'none') {
      const ended = await Promise.race([follower, stopSignals.received])
      if (typeof ended === 'string') return ended
      const result = runResultFromLines(ended)
      console.log(`run-on-android: ${descriptionOfResult(result)}`)
      if (!isPassing(result)) return 1
      await pullUserFiles(adb, run.pull, run.pullTo)
      return 0
    }
    // Log follower failures during an inspector session without skipping the finally block's device cleanup.
    const followed = follower.catch((error: unknown) => {
      console.error(error instanceof ToolFailure ? `run-on-android: ${error.message}` : error)
      return []
    })
    const heard = await Promise.race([
      listening.then(() => true),
      followed.then(() => false),
      sleep(LISTENING_TIMEOUT_MS, false, { ref: false }),
      stopSignals.received,
    ])
    if (typeof heard === 'string') return heard
    if (!heard) {
      console.log('run-on-android: the app printed no "Debugger listening" line')
      return 1
    }
    if (run.session.kind === 'until-interrupted') {
      console.log(`run-on-android: attach a debugger to ${inspectorUrl}; Ctrl-C stops the app`)
      const ended = await Promise.race([followed, stopSignals.received])
      return ended === 'SIGTERM' ? ended : 0
    }
    return await runShell(
      run.session.command,
      { ...process.env, V8_INSPECTOR_URL: inspectorUrl },
      stopSignals.received,
    )
  } finally {
    // Keep signal listeners attached until cleanup finishes: wrappers such as timeout(1) forward
    // signals to the whole process group, so a second signal arriving mid-cleanup would otherwise
    // abort adb forward removal.
    await runAdb(adb, ['shell', 'am', 'force-stop', ANDROID_PACKAGE])
    await Promise.race([follower.catch(() => []), sleep(LOG_END_TIMEOUT_MS, null, { ref: false })])
    for (const localPort of forwarded) {
      await runAdb(adb, ['forward', '--remove', `tcp:${localPort}`])
    }
    stopSignals.stopListening()
  }
}
