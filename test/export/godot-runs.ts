// Subprocess runner for Godot and wrapper commands (such as the export guard). stellar-build's
// runGodotProcess buffers output until exit, accepts no custom env, and cannot stop a non-quitting
// scene after its end line.
import { spawn } from 'node:child_process'

export type GodotRun = {
  command: readonly [string, ...string[]]
  env?: NodeJS.ProcessEnv
  cwd?: string
  /** Receives each line from merged stdout and stderr without its trailing newline. */
  onLine?: (line: string) => void
  /** Prefix that marks logical completion; kills the process if it does not exit within `quitSeconds`. */
  endLine?: string
  quitSeconds?: number
  /** Wall-clock limit in seconds before SIGKILL, or null for no limit. */
  timeoutSeconds: number | null
}

export type GodotRunResult = {
  lines: string[]
  status: number | null
  ending: 'exited' | 'killed-after-end-line' | 'timed-out'
}

// Grandchild processes can inherit the stdout pipe; stop waiting for EOF after this grace period post-exit.
const OUTPUT_AFTER_EXIT_MS = 2000

export function godot(): string {
  return process.env.GODOT ?? 'godot'
}

export function runGodot(run: GodotRun): Promise<GodotRunResult> {
  const lines: string[] = []
  // Merge stdout and stderr in sh to preserve line ordering, and `exec` so SIGKILL reaches the command itself.
  const child = spawn('/bin/sh', ['-c', 'exec "$@" 2>&1', 'sh', ...run.command], {
    cwd: run.cwd,
    env: run.env ?? process.env,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let ending: GodotRunResult['ending'] = 'exited'
  const timers = new Set<NodeJS.Timeout>()
  const kill = (why: GodotRunResult['ending']) => {
    if (child.exitCode !== null || child.signalCode !== null) return
    ending = why
    child.kill('SIGKILL')
  }
  const timeout =
    run.timeoutSeconds === null
      ? null
      : setTimeout(() => kill('timed-out'), run.timeoutSeconds * 1000)
  if (timeout !== null) timers.add(timeout)
  let pending = ''
  let ended = false
  const take = (line: string) => {
    lines.push(line)
    run.onLine?.(line)
    if (!ended && run.endLine !== undefined && line.startsWith(run.endLine)) {
      ended = true
      if (child.exitCode !== null || child.signalCode !== null) return
      // Once endLine appears, replace the overall timeout with the quit grace timer.
      if (timeout !== null) {
        clearTimeout(timeout)
        timers.delete(timeout)
      }
      timers.add(setTimeout(() => kill('killed-after-end-line'), (run.quitSeconds ?? 0) * 1000))
    }
  }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    pending += chunk
    let end = pending.indexOf('\n')
    while (end !== -1) {
      take(pending.slice(0, end).replace(/\r$/, ''))
      pending = pending.slice(end + 1)
      end = pending.indexOf('\n')
    }
  })
  const outputClosed = new Promise<void>(resolve => {
    child.stdout.on('close', () => {
      if (pending !== '') take(pending)
      pending = ''
      resolve()
    })
  })
  return new Promise((resolve, reject) => {
    child.on('error', error => {
      for (const timer of timers) clearTimeout(timer)
      reject(error)
    })
    child.on('exit', async code => {
      for (const timer of timers) clearTimeout(timer)
      const grace = setTimeout(() => child.stdout.destroy(), OUTPUT_AFTER_EXIT_MS)
      await outputClosed
      clearTimeout(grace)
      resolve({ lines, status: code, ending })
    })
  })
}

/** Spawns `command` inheriting stderr (and stdout unless `'ignore'`) and resolves with its exit code, or 1 on signal. */
export function runInheriting(
  command: readonly [string, ...string[]],
  env: NodeJS.ProcessEnv = process.env,
  stdout: 'inherit' | 'ignore' = 'inherit',
): Promise<number> {
  const [program, ...args] = command
  const child = spawn(program, args, { env, stdio: ['ignore', stdout, 'inherit'] })
  return new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('exit', code => resolve(code ?? 1))
  })
}
