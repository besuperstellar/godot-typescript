import { describe, expect, it } from 'vitest'
import { earlyFailure, runGodot, runProblems } from './run-websocket.ts'

const TRACED = [
  'TypeScript: worker 1 WebSocket 1 connecting to wss://localhost:4433/echo',
  'TypeScript: worker 1 WebSocket 1 connecting to 127.0.0.1 port 4433',
  'TypeScript: worker 1 WebSocket 1 securing the connection to localhost',
  'TypeScript: worker 1 WebSocket 1 asking localhost:4433 to upgrade /echo',
  'TypeScript: worker 1 WebSocket 1 open, with protocol bearer_token123',
  'TypeScript: worker 1 WebSocket 1 closing with 1000',
  'TypeScript: worker 1 WebSocket 4 closing: the server sent 4001',
  "TypeScript: worker 1 WebSocket 1 closed with 1000 'done'",
  'TypeScript: worker 1 WebSocket 2 closed with 1006, failed: the TLS handshake failed',
  'TypeScript: worker 1 WebSocket 3 closed with 1006, failed: the connection ended with no close frame',
  'TypeScript: worker 2 WebSocket 1 closed with its worker',
  'TypeScript: worker 3 WebSocket 1 dropped unclosed with its worker',
]
const PASSED = [
  ...TRACED,
  "[expected error] a worker's WebSocket to an untrusted server: the ERROR that follows is intended",
  'ERROR: TLS handshake error: -9984',
  '[typescript-test] end passed=26 failed=0',
]

describe('runProblems', () => {
  it('finds none in a run that ended passing, its one ERROR announced', () => {
    expect(runProblems(PASSED, { kind: 'code', code: 0 })).toEqual([])
  })

  it('finds a failed check, an exit that was not 0 and a signal', () => {
    const failed = PASSED.map(line => line.replace('failed=0', 'failed=2'))
    expect(runProblems(failed, { kind: 'code', code: 1 })).toEqual([
      'Godot exited with 1',
      'the suite failed 2 checks',
    ])
    expect(runProblems(PASSED, { kind: 'signal', signal: 'SIGABRT' })).toEqual([
      'Godot was killed by SIGABRT',
    ])
  })

  it('finds an ERROR no line announced, and a run with no end line', () => {
    const unannounced = [...TRACED, 'ERROR: TLS handshake error: -9984']
    expect(runProblems(unannounced, { kind: 'code', code: 0 })).toEqual([
      'the suite printed no end line',
      'an ERROR nobody announced: ERROR: TLS handshake error: -9984',
    ])
  })

  it('finds each --verbose trace missing', () => {
    const untraced = PASSED.filter(line => !line.includes('dropped unclosed'))
    expect(runProblems(untraced, { kind: 'code', code: 0 })).toEqual([
      "no --verbose trace of a socket its worker's terminate() dropped",
    ])
  })
})

describe('earlyFailure', () => {
  it('finds a suite that did not evaluate, and an ERROR before the first result', () => {
    const unevaluated =
      'ERROR: TypeScript: res://src/workers/websocket-suite.ts did not evaluate: SyntaxError'
    expect(earlyFailure(unevaluated, true)).toBe(`the suite did not evaluate: ${unevaluated}`)
    expect(earlyFailure('ERROR: TLS handshake error: -9984', false)).toBe(
      "an ERROR came before the suite's first result: ERROR: TLS handshake error: -9984",
    )
  })

  it('leaves an ERROR after the first result to runProblems, and a test named for SyntaxError alone', () => {
    expect(earlyFailure('ERROR: TLS handshake error: -9984', true)).toBeUndefined()
    expect(earlyFailure('FAIL a URL that is not ws: is a SyntaxError', false)).toBeUndefined()
  })
})

describe('runGodot', () => {
  function fakeGodot(
    script: string,
    options: { firstResultMs?: number; signal?: AbortSignal } = {},
  ) {
    return runGodot({
      godot: process.execPath,
      args: ['-e', script],
      env: process.env,
      timeoutMs: 60_000,
      ...options,
    })
  }

  it('kills a Godot whose suite did not evaluate, and rejects within a second', async () => {
    const started = Date.now()
    await expect(
      fakeGodot(
        "console.log('ERROR: TypeScript: res://suite.ts did not evaluate: SyntaxError'); setTimeout(() => {}, 60000)",
      ),
    ).rejects.toThrow(/^Godot was killed: the suite did not evaluate/)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('kills a Godot that prints no result line in time', async () => {
    await expect(
      fakeGodot("console.log('Godot Engine v4.7.2'); setTimeout(() => {}, 60000)", {
        firstResultMs: 200,
      }),
    ).rejects.toThrow(/^Godot was killed: it printed no result line within 0.2 s/)
  })

  it('kills Godot when its signal aborts', async () => {
    const interrupt = new AbortController()
    const run = fakeGodot("console.log('[typescript-test] start'); setTimeout(() => {}, 60000)", {
      signal: interrupt.signal,
    })
    setTimeout(() => interrupt.abort('SIGINT'), 100)
    await expect(run).rejects.toThrow(/^Godot was killed: the runner was interrupted \(SIGINT\)/)
  })

  it("returns a finished run's lines and exit code", async () => {
    const run = await fakeGodot(
      "console.log('[typescript-test] start'); console.log('[typescript-test] end passed=1 failed=0')",
    )
    expect(run).toEqual({
      lines: ['[typescript-test] start', '[typescript-test] end passed=1 failed=0'],
      exit: { kind: 'code', code: 0 },
    })
  })
})
