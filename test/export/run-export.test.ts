import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { encodeHelloScreen } from './encode-png.ts'
import {
  comparedTargets,
  desktopCommand,
  type ExportedRun,
  exportedRun,
  exportFile,
  HELLO_SCRIPTED,
  renderingTargets,
  runProblems,
  targetProblems,
} from './run-export.ts'
import { GOAL, GOAL_REACHED, readExpectedEvents } from './run-logs.ts'

const COMMAND = join(import.meta.dirname, 'run-export-command.ts')
const EVENTS = ['[hello] key right', '[hello] moved to 2,4', '[hello] end']

function suite(failed = 0): ExportedRun {
  return exportedRun([`[typescript-test] end passed=500 failed=${failed}`])
}

function hello(events: string[] = EVENTS, extra: string[] = []): ExportedRun {
  return exportedRun([...events, ...extra])
}

describe('desktopCommand', () => {
  it('runs a run that does not render headless', () => {
    expect(desktopCommand('/x/typescript-test.x86_64', '--scene=res://suite.tscn', false)).toEqual([
      '/x/typescript-test.x86_64',
      '--headless',
      '--audio-driver',
      'Dummy',
      '--',
      '--scene=res://suite.tscn',
    ])
  })

  it('names the Compatibility renderer for a run that renders', () => {
    const command = desktopCommand('/x/hello', HELLO_SCRIPTED, true)
    expect(command).not.toContain('--headless')
    expect(command).toEqual([
      '/x/hello',
      '--rendering-method',
      'gl_compatibility',
      '--rendering-driver',
      'opengl3',
      '--audio-driver',
      'Dummy',
      '--',
      '--scripted',
    ])
  })

  it('names the export file for its target', () => {
    expect(exportFile('macos', '/out', 'hello')).toBe('/out/hello.app')
    expect(exportFile('linux', '/out', 'typescript-test')).toBe('/out/typescript-test.x86_64')
  })
})

describe('runProblems', () => {
  it('finds none in a good pair of runs', () => {
    expect(runProblems(new Map([['suite', suite()]]), hello(), EVENTS, false)).toEqual([])
  })

  it('needs no suite for the headless hello game', () => {
    expect(runProblems(new Map(), hello(), EVENTS, false)).toEqual([])
  })

  it('finds a failed suite', () => {
    const problems = runProblems(new Map([['suite', suite(2)]]), hello(), EVENTS, false)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('suite.log: the suite ended: 500 passed, 2 failed')
  })

  it("names each browser's failed suite by its log", () => {
    const suites = new Map([
      ['suite-chromium', suite()],
      ['suite-firefox', suite(1)],
      ['suite-webkit', suite(2)],
    ])
    expect(runProblems(suites, hello(), EVENTS, false)).toEqual([
      'suite-firefox.log: the suite ended: 500 passed, 1 failed',
      'suite-webkit.log: the suite ended: 500 passed, 2 failed',
    ])
  })

  it('finds a differing event log', () => {
    const problems = runProblems(
      new Map([['suite', suite()]]),
      hello(EVENTS.slice(0, 1)),
      EVENTS,
      false,
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('-[hello] moved to 2,4')
  })

  it('needs the screenshots of a run that renders', () => {
    expect(runProblems(new Map([['suite', suite()]]), hello(), EVENTS, true)).toEqual([
      'the hello game printed no start screenshot',
      'the hello game printed no won screenshot',
    ])
  })
})

describe('renderingTargets and comparedTargets', () => {
  it('never render android and headless', () => {
    expect(renderingTargets(['android', 'macos', 'headless', 'web'])).toEqual(['macos', 'web'])
    expect(renderingTargets(['android', 'headless'])).toEqual([])
  })

  it('compare nothing for a single rendering target', () => {
    expect(comparedTargets(['macos', 'android'])).toEqual([])
    expect(comparedTargets(['macos', 'web'])).toEqual(['macos', 'web'])
  })
})

describe('targetProblems', () => {
  it('fails the web target on passing logs with a failed test/web/run.sh', async () => {
    const expected = await readExpectedEvents()
    const shots = [
      `[hello-shot] start ${encodeHelloScreen([1, 4], GOAL).toString('base64')}`,
      `[hello-shot] won ${encodeHelloScreen([4, 6], GOAL_REACHED).toString('base64')}`,
    ]
    const passingHello = hello(expected, shots)
    for (const [webStatus, failing] of [
      [1, true],
      [0, false],
    ] as const) {
      const runs = {
        suites: new Map([['suite-chromium', suite()]]),
        hello: passingHello,
        webStatus,
      }
      const problems = targetProblems(runs, expected, true)
      expect(problems.length > 0, `run.sh exited ${webStatus}`).toBe(failing)
      expect(problems.some(problem => problem.includes('test/web/run.sh exited 1'))).toBe(failing)
    }
  })
})

describe('run-export-command.ts', () => {
  it('exits 2 without a target or with an unknown one, and 0 for --help', () => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [COMMAND, ...args], { encoding: 'utf8' })
    const none = run()
    expect(none.status).toBe(2)
    expect(none.stderr).toContain('--target')
    expect(run('--target', 'windows').status).toBe(2)
    expect(run('--preset', 'x').status).toBe(2)
    expect(run('--help').status).toBe(0)
  })

  it('prints a ToolFailure as its message alone, with no stack, and exits 1', () => {
    // With no ANDROID_HOME or JAVA_HOME, the android target stops before it runs Godot.
    const run = spawnSync(process.execPath, [COMMAND, '--target', 'android'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '' },
    })
    expect(run.status).toBe(1)
    expect(run.stderr).toMatch(/^run-export: no |^ANDROID_HOME is not set/)
    expect(run.stderr).not.toMatch(/^\s+at /m)
  })
})
