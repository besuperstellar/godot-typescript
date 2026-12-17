import { describe, expect, it } from 'vitest'
import { runGodot } from './godot-runs.ts'

function node(script: string): [string, ...string[]] {
  return [process.execPath, '-e', script]
}

describe('runGodot', () => {
  it('waits for a command that exits, with its lines in order and its exit code', async () => {
    const seen: string[] = []
    const result = await runGodot({
      command: node(
        "console.log('one'); console.error('two'); process.stdout.write('three\\r\\nfour'); process.exitCode = 3",
      ),
      onLine: line => seen.push(line),
      timeoutSeconds: 30,
    })
    expect(result).toEqual({ lines: ['one', 'two', 'three', 'four'], status: 3, ending: 'exited' })
    expect(seen).toEqual(result.lines)
  })

  it('kills a command that keeps running after its end line, once its quit time passes', async () => {
    const started = Date.now()
    const result = await runGodot({
      command: node("console.log('[x] end passed=1'); setInterval(() => {}, 1000)"),
      endLine: '[x] end',
      quitSeconds: 0.2,
      timeoutSeconds: 30,
    })
    expect(result).toEqual({
      lines: ['[x] end passed=1'],
      status: null,
      ending: 'killed-after-end-line',
    })
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it('lets a command that quits after its end line exit by itself', async () => {
    const result = await runGodot({
      command: node("console.log('[x] end'); setTimeout(() => console.log('bye'), 100)"),
      endLine: '[x] end',
      quitSeconds: 10,
      timeoutSeconds: 30,
    })
    expect(result).toEqual({ lines: ['[x] end', 'bye'], status: 0, ending: 'exited' })
  })

  it('kills a command that hangs at its timeout', async () => {
    const result = await runGodot({
      command: node("console.log('started'); setInterval(() => {}, 1000)"),
      endLine: '[x] end',
      quitSeconds: 10,
      timeoutSeconds: 0.5,
    })
    expect(result).toEqual({ lines: ['started'], status: null, ending: 'timed-out' })
  })

  it('runs in the given folder with the given environment', async () => {
    const result = await runGodot({
      command: node('console.log(process.cwd(), process.env.GODOT_RUNS_TEST)'),
      cwd: '/',
      env: { ...process.env, GODOT_RUNS_TEST: 'given' },
      timeoutSeconds: 30,
    })
    expect(result.lines).toEqual(['/ given'])
  })

  it('stops waiting for output a process it started keeps open', async () => {
    const started = Date.now()
    const result = await runGodot({
      command: [
        '/bin/sh',
        '-c',
        `"${process.execPath}" -e "setTimeout(() => {}, 6000)" & echo started`,
      ],
      timeoutSeconds: 30,
    })
    expect(result).toEqual({ lines: ['started'], status: 0, ending: 'exited' })
    expect(Date.now() - started).toBeLessThan(5_000)
  })
})
