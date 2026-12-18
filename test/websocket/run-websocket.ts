import { execFile, spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { ToolFailure } from '../../tools/tool-failure.ts'

export const SCENE = 'res://src/workers/websocket-suite.tscn'
// Expected --verbose trace patterns from src/v8/worker_websocket.cpp; every pattern must appear.
const TRACES: Readonly<Record<string, RegExp>> = {
  'a connection starting':
    /^TypeScript: worker \d+ WebSocket \d+ connecting to wss:\/\/localhost:\d+\//,
  'an address tried': /^TypeScript: worker \d+ WebSocket \d+ connecting to 127\.0\.0\.1 port \d+$/,
  'a TLS handshake': /^TypeScript: worker \d+ WebSocket \d+ securing the connection to localhost$/,
  'an upgrade request':
    /^TypeScript: worker \d+ WebSocket \d+ asking localhost:\d+ to upgrade \/echo$/,
  'an open with its protocol':
    /^TypeScript: worker \d+ WebSocket \d+ open, with protocol bearer_token123$/,
  'a close the script began': /^TypeScript: worker \d+ WebSocket \d+ closing with 1000$/,
  'a close the server began':
    /^TypeScript: worker \d+ WebSocket \d+ closing: the server sent 4001$/,
  'a clean close': /^TypeScript: worker \d+ WebSocket \d+ closed with 1000 'done'$/,
  'a failed connection':
    /^TypeScript: worker \d+ WebSocket \d+ closed with 1006, failed: the TLS handshake failed$/,
  'a connection that ended with no close frame':
    /^TypeScript: worker \d+ WebSocket \d+ closed with 1006, failed: the connection ended with no close frame$/,
  "a socket its worker's close() closed":
    /^TypeScript: worker \d+ WebSocket \d+ closed with its worker$/,
  "a socket its worker's terminate() dropped":
    /^TypeScript: worker \d+ WebSocket \d+ dropped unclosed with its worker$/,
}
// Output prefixes that prove the test scene started executing.
const RESULT_LINE = /^(\[typescript-test\] |\[expected error\] |FAIL )/
// Abort if Godot emits no RESULT_LINE within 60 s so a broken startup fails fast.
const FIRST_RESULT_MS = 60_000
const LAST_LINES = 40

export type GodotExit = { kind: 'code'; code: number } | { kind: 'signal'; signal: string }

export type GodotRun = { readonly lines: string[]; readonly exit: GodotExit }

export type GodotOptions = {
  readonly godot: string
  readonly args: readonly string[]
  readonly env: NodeJS.ProcessEnv
  readonly timeoutMs: number
  readonly signal?: AbortSignal
  readonly firstResultMs?: number // defaults to FIRST_RESULT_MS
}

// Returns an immediate abort reason when `line` proves the suite failed to load or errored before
// starting, or undefined otherwise.
export function earlyFailure(line: string, resultSeen: boolean): string | undefined {
  if (line.includes('did not evaluate')) return `the suite did not evaluate: ${line}`
  if (!resultSeen && line.startsWith('ERROR:'))
    return `an ERROR came before the suite's first result: ${line}`
  return undefined
}

// Spawns Godot, echoes test/error/warning lines live, and resolves with all output lines and exit
// status. Kills Godot with SIGKILL and rejects with ToolFailure on earlyFailure, startup stall,
// timeout, or AbortSignal.
export function runGodot(options: GodotOptions): Promise<GodotRun> {
  const child = spawn(options.godot, [...options.args], {
    env: options.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    signal: options.signal,
    killSignal: 'SIGKILL',
  })
  const lines: string[] = []
  const echoed = /^(\[typescript-test\]|\[expected error\]|FAIL |ERROR:|WARNING:)/
  let resultSeen = false
  let failure: string | undefined
  const stop = (reason: string) => {
    if (failure !== undefined) return
    failure = reason
    child.kill('SIGKILL')
  }
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', line => {
      lines.push(line)
      if (echoed.test(line)) console.log(line)
      if (RESULT_LINE.test(line)) resultSeen = true
      const early = earlyFailure(line, resultSeen)
      if (early !== undefined) stop(early)
    })
  }
  const firstResultMs = options.firstResultMs ?? FIRST_RESULT_MS
  const firstResult = setTimeout(() => {
    if (!resultSeen) stop(`it printed no result line within ${firstResultMs / 1000} s`)
  }, firstResultMs)
  const timeout = setTimeout(
    () => stop(`it ran longer than ${options.timeoutMs / 1000} s`),
    options.timeoutMs,
  )
  return new Promise((done, fail) => {
    child.on('error', error => {
      if (error.name === 'AbortError') {
        stop(`the runner was interrupted (${String(options.signal?.reason)})`)
        return
      }
      clearTimeout(firstResult)
      clearTimeout(timeout)
      fail(error)
    })
    child.on('close', (code, signal) => {
      clearTimeout(firstResult)
      clearTimeout(timeout)
      if (failure !== undefined) {
        const last = lines.slice(-LAST_LINES).map(line => `  ${line}`)
        fail(
          new ToolFailure(
            [`Godot was killed: ${failure}`, 'the last lines of its output:', ...last].join('\n'),
          ),
        )
        return
      }
      done({
        lines,
        exit: code === null ? { kind: 'signal', signal: String(signal) } : { kind: 'code', code },
      })
    })
  })
}

type Certificate = { readonly cert: string; readonly key: string }

// Generates a self-signed localhost CA/server certificate pair via openssl for TYPESCRIPT_WORKER_TEST_CA_PEM.
export async function createCertificate(folder: string, name: string): Promise<Certificate> {
  const key = join(folder, `${name}-key.pem`)
  const cert = join(folder, `${name}-cert.pem`)
  const options = [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '2',
    '-keyout',
    key,
    '-out',
    cert,
    '-subj',
    `/CN=localhost/O=godot-typescript ${name}`,
    '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1',
    '-addext',
    'basicConstraints=critical,CA:TRUE',
  ]
  try {
    await promisify(execFile)('openssl', options)
  } catch (error) {
    throw new ToolFailure(
      `run-websocket: openssl couldn't make a certificate: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  return { cert: await readFile(cert, 'utf8'), key: await readFile(key, 'utf8') }
}

// Checks a completed SCENE run for non-zero/signalled exit, missing or failing end summary,
// unannounced ERROR: lines, or missing --verbose trace lines.
export function runProblems(lines: readonly string[], exit: GodotExit): string[] {
  return suiteProblems(lines, exit, TRACES)
}

// Checks a completed suite run for non-zero/signalled exit, missing or failing end summary,
// unannounced ERROR: lines, or any trace pattern in `traces` absent from `lines`.
export function suiteProblems(
  lines: readonly string[],
  exit: GodotExit,
  traces: Readonly<Record<string, RegExp>>,
): string[] {
  const problems: string[] = []
  if (exit.kind === 'signal') problems.push(`Godot was killed by ${exit.signal}`)
  else if (exit.code !== 0) problems.push(`Godot exited with ${exit.code}`)
  const end = lines
    .map(line => /^\[typescript-test\] end passed=(\d+) failed=(\d+)$/.exec(line.trim()))
    .find(match => match !== null)
  if (end === undefined) problems.push('the suite printed no end line')
  else if (end[2] !== '0') problems.push(`the suite failed ${end[2]} checks`)
  let announced = false
  for (const line of lines) {
    if (line.startsWith('[expected error]')) {
      announced = true
    } else if (line.startsWith('ERROR:')) {
      if (!announced) problems.push(`an ERROR nobody announced: ${line}`)
      announced = false
    }
  }
  for (const [what, trace] of Object.entries(traces)) {
    if (!lines.some(line => trace.test(line))) problems.push(`no --verbose trace of ${what}`)
  }
  return problems
}
