import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { comparisonProblems, pixelsFromPng, shotDifference } from './compare-exports.ts'
import { encodePng } from './encode-png.ts'

const COMMAND = join(import.meta.dirname, 'compare-exports-command.ts')

// 3x2 RGB fixture with distinct neighboring bytes so all five PNG row predictors produce different outputs.
const RGB_ROWS = [
  Uint8Array.from([10, 20, 30, 200, 100, 50, 255, 0, 128]),
  Uint8Array.from([12, 250, 31, 7, 99, 60, 1, 2, 3]),
]
const RGB = Uint8Array.from([...(RGB_ROWS[0] ?? []), ...(RGB_ROWS[1] ?? [])])

function rgba(rows: Uint8Array[]): Uint8Array[] {
  return rows.map(row => {
    const out: number[] = []
    for (let index = 0; index < row.length; index += 3)
      out.push(...row.subarray(index, index + 3), 255)
    return Uint8Array.from(out)
  })
}

describe('pixelsFromPng', () => {
  it('reads every row filter, RGB and RGBA', () => {
    for (let kind = 0; kind < 5; kind++) {
      expect(pixelsFromPng(encodePng(3, 2, RGB_ROWS, { kind })), `filter ${kind}, RGB`).toEqual({
        width: 3,
        height: 2,
        rgb: RGB,
      })
      expect(
        pixelsFromPng(encodePng(3, 2, rgba(RGB_ROWS), { channels: 4, kind })),
        `filter ${kind}, RGBA`,
      ).toEqual({ width: 3, height: 2, rgb: RGB })
    }
  })

  it('refuses a 16-bit or interlaced PNG', () => {
    expect(() => pixelsFromPng(encodePng(3, 2, RGB_ROWS, { depth: 16 }))).toThrow('16-bit')
    expect(() => pixelsFromPng(encodePng(3, 2, RGB_ROWS, { interlace: 1 }))).toThrow('interlaced')
  })
})

describe('shotDifference', () => {
  it('finds no difference between the same pixels', () => {
    const pixels = { width: 3, height: 2, rgb: RGB }
    expect(shotDifference(pixels, pixels)).toEqual({ differing: 0, largest: 0 })
  })

  it('counts pixels beyond the tolerance and not those within it', () => {
    const changed = Uint8Array.from(RGB)
    changed[0] = (changed[0] ?? 0) + 2 // within
    changed[4] = (changed[4] ?? 0) + 3 // beyond
    changed[13] = (changed[13] ?? 0) - 9 // beyond, the largest
    const difference = shotDifference(
      { width: 3, height: 2, rgb: RGB },
      { width: 3, height: 2, rgb: changed },
    )
    expect(difference).toEqual({ differing: 2, largest: 9 })
  })
})

describe('comparisonProblems', () => {
  let root = ''
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'compare-exports-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  async function resultFolder(name: string, shots: Record<string, Uint8Array>): Promise<string> {
    const folder = join(root, name)
    await mkdir(join(folder, 'shots'), { recursive: true })
    for (const [shot, data] of Object.entries(shots)) {
      await writeFile(join(folder, 'shots', `${shot}.png`), data)
    }
    return folder
  }

  it('passes equal folders', async () => {
    const shots = { start: encodePng(3, 2, RGB_ROWS), won: encodePng(3, 2, RGB_ROWS, { kind: 4 }) }
    const folders = [await resultFolder('a', shots), await resultFolder('b', shots)]
    expect(await comparisonProblems(folders, () => {})).toEqual([])
  })

  it('names a missing shot and a size mismatch', async () => {
    const first = await resultFolder('a', {
      start: encodePng(3, 2, RGB_ROWS),
      won: encodePng(3, 2, RGB_ROWS),
    })
    const second = await resultFolder('b', { start: encodePng(3, 1, RGB_ROWS.slice(0, 1)) })
    const problems = await comparisonProblems([first, second], () => {})
    expect(problems).toHaveLength(2)
    expect(problems[0]).toContain("has shots ['start.png']")
    expect(problems[1]).toContain('start.png')
    expect(problems[1]).toContain('3×1')
  })

  it('exits 0 on equal folders, 1 on a difference, and 2 with one folder', async () => {
    const shots = { start: encodePng(3, 2, RGB_ROWS) }
    const a = await resultFolder('a', shots)
    const b = await resultFolder('b', shots)
    const c = await resultFolder('c', { start: encodePng(3, 1, RGB_ROWS.slice(0, 1)) })
    const run = (...folders: string[]) =>
      spawnSync(process.execPath, [COMMAND, ...folders], { encoding: 'utf8' })
    const equal = run(a, b)
    expect(equal.status).toBe(0)
    expect(equal.stdout).toContain('every shot equal within 2 across 2 folders')
    const different = run(a, c)
    expect(different.status).toBe(1)
    expect(different.stderr).toContain('compare-exports: start.png:')
    expect(run(a).status).toBe(2)
  })
})
