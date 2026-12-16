import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { encodeHelloScreen } from './encode-png.ts'
import {
  editorExitProblems,
  eventsDifference,
  GOAL,
  GOAL_REACHED,
  HELLO_END,
  helloEvents,
  helloProblems,
  helloShots,
  isPassing,
  LAST_LINES,
  readExpectedEvents,
  runResultFromLines,
  shotProblems,
  TS_PLUGIN_LINES,
  tsPluginProblems,
} from './run-logs.ts'

const COMMAND = join(import.meta.dirname, 'run-logs-command.ts')

function base64(text: string): string {
  return Buffer.from(text).toString('base64')
}

describe('runResultFromLines', () => {
  it('reads a suite that passed', () => {
    const result = runResultFromLines([
      '136 passed, 0 failed',
      '[typescript-test] end passed=136 failed=0',
    ])
    expect(result).toEqual({ kind: 'suite-ended', passed: 136, failed: 0 })
    expect(isPassing(result)).toBe(true)
  })

  it('reads a suite that failed', () => {
    const result = runResultFromLines(['FAIL x', '[typescript-test] end passed=135 failed=1'])
    expect(result).toEqual({ kind: 'suite-ended', passed: 135, failed: 1 })
    expect(isPassing(result)).toBe(false)
  })

  it('reads a bench and a bunnymark end line', () => {
    expect(runResultFromLines(['  static_call 15.0 ns', '[typescript-test] end bench'])).toEqual({
      kind: 'benchmark-ended',
      benchmark: 'bench',
    })
    const result = runResultFromLines([
      'BUNNYMARK language=typescript',
      '[typescript-test] end bunnymark',
    ])
    expect(result).toEqual({ kind: 'benchmark-ended', benchmark: 'bunnymark' })
    expect(isPassing(result)).toBe(true)
  })

  it('fails a run with no end line, keeping its last lines', () => {
    const lines = Array.from({ length: 30 }, (_, number) => `line ${number}`)
    const result = runResultFromLines(lines)
    expect(result).toEqual({ kind: 'not-ended', lastLines: lines.slice(-LAST_LINES) })
    expect(isPassing(result)).toBe(false)
  })
})

describe('helloEvents', () => {
  it('keeps only the hello lines, in order, never a shot', () => {
    const lines = [
      'Godot Engine v4.7.2',
      '[hello] key right',
      '[hello-shot] start aGk=',
      'noise',
      '[hello] moved to 2,4\r',
    ]
    expect(helloEvents(lines)).toEqual(['[hello] key right', '[hello] moved to 2,4'])
  })
})

describe('helloShots', () => {
  it("reads a shot line's bytes, the last of one name winning", () => {
    const lines = [
      `[hello-shot] start ${base64('\x89PNG first')}`,
      `[hello-shot] won ${base64('\x89PNG other')}`,
      `[hello-shot] start ${base64('\x89PNG second')}`,
      '[hello] key right',
    ]
    expect(helloShots(lines)).toEqual(
      new Map([
        ['start', Buffer.from('\x89PNG second')],
        ['won', Buffer.from('\x89PNG other')],
      ]),
    )
  })

  it('leaves out a cut line', () => {
    expect(helloShots(['[hello-shot] start aGVsbG8'])).toEqual(new Map())
  })
})

describe('eventsDifference', () => {
  it('finds no difference between equal logs', () => {
    const events = ['[hello] key right', '[hello] moved to 2,4']
    expect(eventsDifference(events, [...events])).toEqual([])
  })

  it('names the first differing line', () => {
    const difference = eventsDifference(
      ['[hello] key right', '[hello] moved to 3,4'],
      ['[hello] key right', '[hello] moved to 2,4'],
    )
    expect(difference).toContain('-[hello] moved to 2,4')
    expect(difference).toContain('+[hello] moved to 3,4')
  })

  it("writes difflib's unified diff, three lines of context in a hunk", () => {
    const expected = [...'abcdefghijklmn']
    const actual = [...'abcdEfghijklmno']
    expect(eventsDifference(actual, expected)).toEqual([
      '--- expected-events.txt',
      '+++ this run',
      '@@ -2,7 +2,7 @@',
      ' b',
      ' c',
      ' d',
      '-e',
      '+E',
      ' f',
      ' g',
      ' h',
      '@@ -12,3 +12,4 @@',
      ' l',
      ' m',
      ' n',
      '+o',
    ])
    expect(eventsDifference([], ['a'])).toEqual([
      '--- expected-events.txt',
      '+++ this run',
      '@@ -1 +0,0 @@',
      '-a',
    ])
  })
})

describe('helloProblems', () => {
  it('passes the expected events', async () => {
    const expected = await readExpectedEvents()
    expect(helloProblems(['Godot Engine v4.7.2', ...expected], expected)).toEqual([])
  })

  it('fails a missing end line as a difference', async () => {
    const expected = await readExpectedEvents()
    const problems = helloProblems(expected.slice(0, -1), expected)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(`-${HELLO_END}`)
  })

  it('fails an error line', async () => {
    const expected = await readExpectedEvents()
    const problems = helloProblems(
      [...expected, 'ERROR: something broke', '   at: somewhere'],
      expected,
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('ERROR: something broke')
  })

  it('fails a module evaluated on demand', async () => {
    const expected = await readExpectedEvents()
    const warning =
      'WARNING: TypeScript: res://game/grid.ts was evaluated when Godot first needed it'
    const problems = helloProblems([...expected, warning], expected)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('evaluated on demand')
  })
})

describe('shotProblems', () => {
  it("passes the scripted play's screens", () => {
    const shots = new Map([
      ['start', encodeHelloScreen([1, 4], GOAL)],
      ['won', encodeHelloScreen([4, 6], GOAL_REACHED)],
    ])
    expect(shotProblems(shots)).toEqual([])
  })

  it('fails a missing shot', () => {
    expect(shotProblems(new Map([['start', encodeHelloScreen([1, 4], GOAL)]]))).toEqual([
      'the hello game printed no won screenshot',
    ])
  })

  it('fails a pixel beyond the tolerance, naming its sample', () => {
    const shots = new Map([
      ['start', encodeHelloScreen([1, 4], GOAL)],
      ['won', encodeHelloScreen([4, 6], GOAL)],
    ])
    const problems = shotProblems(shots)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain("at 81,121 (the goal's corner)")
    expect(problems[0]).toContain('shows (40, 120, 255)')
  })

  it('fails an unreadable shot', () => {
    const shots = new Map([
      ['start', Buffer.from('not a png')],
      ['won', encodeHelloScreen([4, 6], GOAL_REACHED)],
    ])
    expect(shotProblems(shots)).toEqual(["the start screenshot can't be read: not a PNG"])
  })
})

describe('editorExitProblems', () => {
  it('passes a clean exit', () => {
    expect(editorExitProblems(['Godot Engine v4.7.2', '[ts-plugin] late construct ok'])).toEqual([])
  })

  it('fails the EditorSettings error, quoting it', () => {
    const error =
      'ERROR: EditorSettings not instantiated yet when getting setting "export/android/shutdown_adb_on_exit".'
    const problems = editorExitProblems(['Godot Engine v4.7.2', error, '   at: _EDITOR_GET'])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(error)
  })
})

describe('tsPluginProblems', () => {
  const lines = () => Object.values(TS_PLUGIN_LINES).map(start => `${start} and more\r`)

  it('passes every line once', () => {
    expect(tsPluginProblems(lines())).toEqual([])
  })

  it('passes a line more than once', () => {
    const once = lines()
    const second = once[1] ?? ''
    expect(tsPluginProblems([...once, second, second, second])).toEqual([])
  })

  it('fails a missing line, naming what it shows', () => {
    expect(tsPluginProblems(lines().filter(line => !line.includes('late construct')))).toEqual([
      "the TypeScript plugin's log lacks the tool script's late construction: no line starting " +
        "'[ts-plugin] late construct ok'",
    ])
  })

  it('fails a failed late use', () => {
    const problems = tsPluginProblems(
      lines().map(line =>
        line.replace('late use ok in _exit_tree', 'late use failed in _exit_tree'),
      ),
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('late use in _exit_tree')
  })
})

describe('run-logs-command.ts', () => {
  let folder = ''
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'run-logs-'))
  })
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true })
  })

  function run(...args: string[]) {
    return spawnSync(process.execPath, [COMMAND, ...args], { encoding: 'utf8' })
  }

  it('exits 0 on a passing log, 1 on a failing one, and 2 on other arguments', async () => {
    const log = join(folder, 'editor.log')
    await writeFile(log, `${Object.values(TS_PLUGIN_LINES).join('\n')}\n`)
    const passed = run('check-ts-plugin', log)
    expect(passed.status).toBe(0)
    expect(passed.stdout).toContain("the TypeScript plugin's lines are all there")
    expect(run('check-editor-exit', log).status).toBe(0)
    const hello = run('check-hello', log)
    expect(hello.status).toBe(1)
    expect(hello.stderr).toContain("run-logs: the hello game's events differ")
    expect(run('check-everything', log).status).toBe(2)
    expect(run('check-hello').status).toBe(2)
  })

  it('passes the expected events with check-hello', async () => {
    const log = join(folder, 'hello.log')
    await writeFile(log, `${(await readExpectedEvents()).join('\n')}\n`)
    expect(run('check-hello', log).status).toBe(0)
  })
})
