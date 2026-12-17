import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pixelsFromPng, TOLERANCE } from './compare-exports.ts'

const EXPECTED_EVENTS = resolve(import.meta.dirname, '../../examples/hello/expected-events.txt')
const EVENT_PREFIX = '[hello] '
const SHOT_PREFIX = '[hello-shot] '
export const HELLO_END = '[hello] end'
export const LAST_LINES = 20
// Prefixes emitted on errors by Godot and by test/web/run_browser.mjs.
const ERROR_PREFIXES = ['ERROR:', 'USER ERROR:', 'SCRIPT ERROR:', 'Uncaught:']
const ON_DEMAND_WARNING = 'was evaluated when Godot first needed it'
// Logged at exit when JavaScript retains an editor object (such as EditorExportPlatformAndroid) past EditorSettings teardown.
const EDITOR_SETTINGS_GONE = 'EditorSettings not instantiated'
// Expected lines from test/addons/ts_plugin/ during --editor-check (Godot queries export plugins per preset, so lines may repeat).
export const TS_PLUGIN_LINES: Readonly<Record<string, string>> = {
  'the plugin entering the tree': '[ts-plugin] the plugin entered the tree',
  '_supports_platform seeing instanceof EditorExportPlatformAndroid true':
    '[ts-plugin] _supports_platform Android: instanceof EditorExportPlatformAndroid true',
  "the tool script's editor_interface being the EditorInterface singleton":
    '[ts-plugin] editor_interface is the EditorInterface singleton: true',
  "the tool script's late use in _exit_tree": '[ts-plugin] late use ok in _exit_tree',
  "the tool script's late use in NOTIFICATION_PREDELETE":
    '[ts-plugin] late use ok in NOTIFICATION_PREDELETE',
  "the tool script's late construction": '[ts-plugin] late construct ok',
}

export type Rgb = readonly [number, number, number]

// Palette from examples/hello/game/grid.ts.
export const BACKGROUND: Rgb = [24, 28, 48]
export const PLAYER: Rgb = [255, 214, 0]
export const GOAL: Rgb = [40, 120, 255]
export const GOAL_REACHED: Rgb = [40, 200, 80]

type Sample = { what: string; x: number; y: number; rgb: Rgb }

// Sample coordinates in the 320x180 viewport (20px grid; 12x12 player inset by 4px). Player moves
// from (1,4) to (4,6); (81,121) samples the uncovered corner of the goal at (4,6).
const SHOT_SAMPLES: Readonly<Record<string, readonly Sample[]>> = {
  start: [
    { what: "the player's centre", x: 30, y: 90, rgb: PLAYER },
    { what: "the goal's corner", x: 81, y: 121, rgb: GOAL },
    { what: 'the background', x: 300, y: 10, rgb: BACKGROUND },
  ],
  won: [
    { what: "the player's centre", x: 90, y: 130, rgb: PLAYER },
    { what: "the goal's corner", x: 81, y: 121, rgb: GOAL_REACHED },
    { what: 'the background', x: 300, y: 10, rgb: BACKGROUND },
  ],
}

export type RunResult =
  | { kind: 'suite-ended'; passed: number; failed: number }
  | { kind: 'benchmark-ended'; benchmark: 'bench' | 'bunnymark' }
  | { kind: 'not-ended'; lastLines: string[] }

export function runResultFromLines(lines: readonly string[]): RunResult {
  for (const line of lines) {
    const suite = /^\[typescript-test\] end passed=(\d+) failed=(\d+)$/.exec(line.trim())
    if (suite !== null) {
      return { kind: 'suite-ended', passed: Number(suite[1]), failed: Number(suite[2]) }
    }
    const benchmark = /^\[typescript-test\] end (bench|bunnymark)$/.exec(line.trim())
    if (benchmark !== null) {
      return {
        kind: 'benchmark-ended',
        benchmark: benchmark[1] === 'bench' ? 'bench' : 'bunnymark',
      }
    }
  }
  return { kind: 'not-ended', lastLines: lines.slice(-LAST_LINES) }
}

export function isPassing(result: RunResult): boolean {
  switch (result.kind) {
    case 'suite-ended':
      return result.failed === 0
    case 'benchmark-ended':
      return true
    case 'not-ended':
      return false
    default: {
      const _exhaustive: never = result
      return _exhaustive
    }
  }
}

export function descriptionOfResult(result: RunResult): string {
  switch (result.kind) {
    case 'suite-ended':
      return `the suite ended: ${result.passed} passed, ${result.failed} failed`
    case 'benchmark-ended':
      return `${result.benchmark} ended`
    case 'not-ended':
      return `the run stopped before its end line; its last lines:\n  ${result.lastLines.join('\n  ')}`
    default: {
      const _exhaustive: never = result
      return _exhaustive
    }
  }
}

export function helloEvents(lines: readonly string[]): string[] {
  return lines.map(line => line.trim()).filter(line => line.startsWith(EVENT_PREFIX))
}

/** Decodes valid padded base64, returning null on truncated log lines instead of Buffer.from's lenient partial decode. */
function strictBase64(text: string): Uint8Array | null {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null
  return Buffer.from(text, 'base64')
}

/** Extracts "[hello-shot] <name> <base64>" PNGs by name, keeping the latest complete line per name. */
export function helloShots(lines: readonly string[]): Map<string, Uint8Array> {
  const shots = new Map<string, Uint8Array>()
  for (const line of lines) {
    const text = line.trim()
    if (!text.startsWith(SHOT_PREFIX)) continue
    const parts = text.slice(SHOT_PREFIX.length).split(' ')
    const [name, encoded] = parts
    if (parts.length !== 2 || name === undefined || encoded === undefined) continue
    const png = strictBase64(encoded)
    if (png !== null) shots.set(name, png)
  }
  return shots
}

type Opcode = {
  tag: 'equal' | 'replace' | 'delete' | 'insert'
  i1: number
  i2: number
  j1: number
  j2: number
}

/** Computes LCS edit opcodes from `a` to `b`, matching Python difflib.SequenceMatcher.get_opcodes. */
function opcodes(a: readonly string[], b: readonly string[]): Opcode[] {
  const common = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const row = common[i] ?? []
      row[j] =
        a[i] === b[j]
          ? (common[i + 1]?.[j + 1] ?? 0) + 1
          : Math.max(common[i + 1]?.[j] ?? 0, row[j + 1] ?? 0)
    }
  }
  const codes: Opcode[] = []
  const push = (tag: Opcode['tag'], i1: number, i2: number, j1: number, j2: number) => {
    const last = codes.at(-1)
    if (last !== undefined && last.tag === tag) {
      last.i2 = i2
      last.j2 = j2
    } else codes.push({ tag, i1, i2, j1, j2 })
  }
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      push('equal', i, i + 1, j, j + 1)
      i++
      j++
      continue
    }
    const i1 = i
    const j1 = j
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) break
      const skipA = common[i + 1]?.[j] ?? 0
      const skipB = common[i]?.[j + 1] ?? 0
      if (j >= b.length || (i < a.length && skipA >= skipB)) i++
      else j++
    }
    const tag = i > i1 && j > j1 ? 'replace' : i > i1 ? 'delete' : 'insert'
    codes.push({ tag, i1, i2: i, j1, j2: j })
  }
  return codes
}

function groupedOpcodes(codes: Opcode[], context: number): Opcode[][] {
  const edits =
    codes.length > 0
      ? codes.map(code => ({ ...code }))
      : [{ tag: 'equal' as const, i1: 0, i2: 1, j1: 0, j2: 1 }]
  const first = edits[0]
  if (first !== undefined && first.tag === 'equal') {
    first.i1 = Math.max(first.i1, first.i2 - context)
    first.j1 = Math.max(first.j1, first.j2 - context)
  }
  const last = edits.at(-1)
  if (last !== undefined && last.tag === 'equal') {
    last.i2 = Math.min(last.i2, last.i1 + context)
    last.j2 = Math.min(last.j2, last.j1 + context)
  }
  const groups: Opcode[][] = []
  let group: Opcode[] = []
  for (const code of edits) {
    let { i1, j1 } = code
    if (code.tag === 'equal' && code.i2 - code.i1 > 2 * context) {
      group.push({
        ...code,
        i2: Math.min(code.i2, i1 + context),
        j2: Math.min(code.j2, j1 + context),
      })
      groups.push(group)
      group = []
      i1 = Math.max(i1, code.i2 - context)
      j1 = Math.max(j1, code.j2 - context)
    }
    group.push({ ...code, i1, j1 })
  }
  if (group.length > 0 && !(group.length === 1 && group[0]?.tag === 'equal')) groups.push(group)
  return groups
}

function unifiedRange(start: number, stop: number): string {
  const length = stop - start
  if (length === 1) return `${start + 1}`
  return `${length === 0 ? start : start + 1},${length}`
}

/** Formats a 3-line-context unified diff from `expected` to `actual`, or `[]` when identical. */
export function eventsDifference(actual: readonly string[], expected: readonly string[]): string[] {
  const groups = groupedOpcodes(opcodes(expected, actual), 3)
  if (groups.length === 0) return []
  const lines = ['--- expected-events.txt', '+++ this run']
  for (const group of groups) {
    const first = group[0]
    const last = group.at(-1)
    if (first === undefined || last === undefined) continue
    lines.push(`@@ -${unifiedRange(first.i1, last.i2)} +${unifiedRange(first.j1, last.j2)} @@`)
    for (const code of group) {
      if (code.tag === 'equal') {
        lines.push(...expected.slice(code.i1, code.i2).map(line => ` ${line}`))
        continue
      }
      if (code.tag !== 'insert')
        lines.push(...expected.slice(code.i1, code.i2).map(line => `-${line}`))
      if (code.tag !== 'delete')
        lines.push(...actual.slice(code.j1, code.j2).map(line => `+${line}`))
    }
  }
  return lines
}

/** Splits on CR, LF, or CRLF without producing a trailing `""` after a final newline. */
export function splitLines(text: string): string[] {
  const lines = text.split(/\r\n|\r|\n/)
  if (lines.at(-1) === '') lines.pop()
  return lines
}

export async function readExpectedEvents(): Promise<string[]> {
  return splitLines(await readFile(EXPECTED_EVENTS, 'utf8')).filter(line => line !== '')
}

export function helloProblems(lines: readonly string[], expected: readonly string[]): string[] {
  const problems: string[] = []
  const difference = eventsDifference(helloEvents(lines), expected)
  if (difference.length > 0) {
    problems.push(
      `the hello game's events differ from examples/hello/expected-events.txt:\n${difference.join('\n')}`,
    )
  }
  const errors = lines
    .map(line => line.trim())
    .filter(line => ERROR_PREFIXES.some(prefix => line.startsWith(prefix)))
  if (errors.length > 0) {
    problems.push(`the hello game's log has errors:\n  ${errors.slice(0, LAST_LINES).join('\n  ')}`)
  }
  const onDemand = lines.filter(line => line.includes(ON_DEMAND_WARNING)).map(line => line.trim())
  if (onDemand.length > 0) {
    problems.push(`a module was evaluated on demand:\n  ${onDemand.join('\n  ')}`)
  }
  return problems
}

function rgbText(rgb: readonly number[]): string {
  return `(${rgb.join(', ')})`
}

export function shotProblems(shots: ReadonlyMap<string, Uint8Array>): string[] {
  const problems: string[] = []
  for (const [name, samples] of Object.entries(SHOT_SAMPLES)) {
    const shot = shots.get(name)
    if (shot === undefined) {
      problems.push(`the hello game printed no ${name} screenshot`)
      continue
    }
    let pixels: ReturnType<typeof pixelsFromPng>
    try {
      pixels = pixelsFromPng(shot)
    } catch (error) {
      problems.push(
        `the ${name} screenshot can't be read: ${error instanceof Error ? error.message : error}`,
      )
      continue
    }
    if (pixels.width !== 320 || pixels.height !== 180) {
      problems.push(`the ${name} screenshot is ${pixels.width}×${pixels.height}, not 320×180`)
      continue
    }
    for (const sample of samples) {
      const at = (sample.y * pixels.width + sample.x) * 3
      const got = [...pixels.rgb.subarray(at, at + 3)]
      if (got.some((channel, index) => Math.abs(channel - (sample.rgb[index] ?? 0)) > TOLERANCE)) {
        problems.push(
          `the ${name} screenshot shows ${rgbText(got)} at ${sample.x},${sample.y} (${sample.what}), ` +
            `not ${rgbText(sample.rgb)}`,
        )
      }
    }
  }
  return problems
}

export function editorExitProblems(lines: readonly string[]): string[] {
  const gone = lines.filter(line => line.includes(EDITOR_SETTINGS_GONE)).map(line => line.trim())
  if (gone.length === 0) return []
  return [
    'the editor destroyed an object after its EditorSettings as it quit:\n  ' +
      gone.slice(0, LAST_LINES).join('\n  '),
  ]
}

export function tsPluginProblems(lines: readonly string[]): string[] {
  const stripped = lines.map(line => line.trim())
  return Object.entries(TS_PLUGIN_LINES)
    .filter(([, start]) => !stripped.some(line => line.startsWith(start)))
    .map(
      ([what, start]) => `the TypeScript plugin's log lacks ${what}: no line starting '${start}'`,
    )
}
