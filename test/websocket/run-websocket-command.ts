// Runs test/src/workers/websocket-suite.tscn headless with --verbose against two local wss: servers
// (one trusted via TYPESCRIPT_WORKER_TEST_CA_PEM, one untrusted). Forwards GODOT and environment
// variables such as TSAN_OPTIONS. Kept separate from run-websocket.ts because Node < 24.2 lacks
// import.meta.main.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { ToolFailure } from '../../tools/tool-failure.ts'
import { createCertificate, runGodot, runProblems, SCENE } from './run-websocket.ts'
import { startWebSocketServer, type WebSocketServer } from './wss-server.ts'

const PROJECT = resolve(import.meta.dirname, '..')
// Under ThreadSanitizer the suite takes about a minute; on a normal build, seconds.
const TIMEOUT_MS = 15 * 60 * 1000
const LAST_LINES = 40

async function runWebSocketSuite(signal: AbortSignal): Promise<number> {
  const godot = process.env.GODOT ?? 'godot'
  const folder = await mkdtemp(join(tmpdir(), 'websocket-suite-'))
  const servers: WebSocketServer[] = []
  try {
    const trusted = await createCertificate(folder, 'trusted')
    const server = await startWebSocketServer({ tls: trusted })
    servers.push(server)
    const untrustedServer = await startWebSocketServer({
      tls: await createCertificate(folder, 'untrusted'),
    })
    servers.push(untrustedServer)
    const args = [
      '--headless',
      '--verbose',
      '--path',
      PROJECT,
      SCENE,
      '--',
      `--websocket-port=${server.port}`,
      `--untrusted-port=${untrustedServer.port}`,
    ]
    const env = { ...process.env, TYPESCRIPT_WORKER_TEST_CA_PEM: trusted.cert }
    const { lines, exit } = await runGodot({ godot, args, env, timeoutMs: TIMEOUT_MS, signal })
    const problems = runProblems(lines, exit)
    if (problems.length === 0) {
      console.log('websocket: the worker WebSocket tests passed')
      return 0
    }
    // Omit Godot's --verbose StringName leak dump when printing failure context.
    const output = lines.filter(line => !/^(Orphan )?StringName: /.test(line))
    console.error('the last lines of its output:')
    for (const line of output.slice(-LAST_LINES)) console.error(`  ${line}`)
    for (const problem of problems) console.error(`websocket: ${problem}`)
    return 1
  } finally {
    await Promise.all(servers.map(server => server.close()))
    await rm(folder, { recursive: true, force: true })
  }
}

const interrupt = new AbortController()
for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => interrupt.abort(name))
try {
  process.exitCode = await runWebSocketSuite(interrupt.signal)
} catch (error) {
  if (!(error instanceof ToolFailure)) throw error
  console.error(error.message)
  process.exitCode = 1
}
