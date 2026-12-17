// Compares hello-game screenshots across export targets. The game renders flat 8-bit colors on
// integer pixel bounds in a 320x180 viewport; TOLERANCE allows minor GPU or driver rounding while
// staying well below the gap between palette colors. Event logs are checked per target before this
// comparison runs.
import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { inflateSync } from 'node:zlib'

export const TOLERANCE = 2
export const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
// Channel count for PNG color types 2 (RGB) and 6 (RGBA).
const COLOUR_TYPE_CHANNELS = new Map([
  [2, 3],
  [6, 4],
])

export type Pixels = { width: number; height: number; rgb: Uint8Array }

export type ShotDifference = {
  /** The pixels with a channel beyond the tolerance. */
  differing: number
  /** The largest channel difference. */
  largest: number
}

export function paeth(left: number, above: number, upperLeft: number): number {
  const estimate = left + above - upperLeft
  const toLeft = Math.abs(estimate - left)
  const toAbove = Math.abs(estimate - above)
  const toUpperLeft = Math.abs(estimate - upperLeft)
  if (toLeft <= toAbove && toLeft <= toUpperLeft) return left
  return toAbove <= toUpperLeft ? above : upperLeft
}

function unfilteredRows(
  data: Uint8Array,
  width: number,
  height: number,
  channels: number,
): Uint8Array[] {
  const stride = width * channels
  const rows: Uint8Array[] = []
  let previous = new Uint8Array(stride)
  let at = 0
  for (let y = 0; y < height; y++) {
    const kind = data[at] ?? 0
    const row = Uint8Array.from(data.subarray(at + 1, at + 1 + stride))
    at += 1 + stride
    for (let index = 0; index < stride; index++) {
      const left = index >= channels ? (row[index - channels] ?? 0) : 0
      const above = previous[index] ?? 0
      const upperLeft = index >= channels ? (previous[index - channels] ?? 0) : 0
      const value = row[index] ?? 0
      if (kind === 1) row[index] = value + left
      else if (kind === 2) row[index] = value + above
      else if (kind === 3) row[index] = value + Math.floor((left + above) / 2)
      else if (kind === 4) row[index] = value + paeth(left, above, upperLeft)
      else if (kind !== 0) throw new Error(`a PNG row filter of ${kind}`)
    }
    rows.push(row)
    previous = row
  }
  return rows
}

/** Decodes an 8-bit non-interlaced RGB or RGBA PNG (such as Godot's save_png_to_buffer output), dropping alpha. */
export function pixelsFromPng(data: Uint8Array): Pixels {
  if (!PNG_SIGNATURE.every((byte, index) => data[index] === byte)) throw new Error('not a PNG')
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let at = PNG_SIGNATURE.length
  let header: Uint8Array | null = null
  const compressed: Uint8Array[] = []
  while (at + 8 <= data.length) {
    const length = view.getUint32(at)
    const kind = new TextDecoder().decode(data.subarray(at + 4, at + 8))
    const body = data.subarray(at + 8, at + 8 + length)
    at += 12 + length
    if (kind === 'IHDR') header = body
    else if (kind === 'IDAT') compressed.push(body)
    else if (kind === 'IEND') break
  }
  if (header === null || header.length !== 13) throw new Error('a PNG without its IHDR')
  const fields = new DataView(header.buffer, header.byteOffset, header.byteLength)
  const width = fields.getUint32(0)
  const height = fields.getUint32(4)
  const depth = fields.getUint8(8)
  const colourType = fields.getUint8(9)
  const interlace = fields.getUint8(12)
  if (depth !== 8) throw new Error(`a ${depth}-bit PNG; only 8-bit is read`)
  const channels = COLOUR_TYPE_CHANNELS.get(colourType)
  if (channels === undefined) {
    throw new Error(`a PNG of colour type ${colourType}; only RGB (2) and RGBA (6) are read`)
  }
  if (interlace !== 0) throw new Error('an interlaced PNG')
  const rows = unfilteredRows(inflateSync(Buffer.concat(compressed)), width, height, channels)
  const rgb = new Uint8Array(width * height * 3)
  let out = 0
  for (const row of rows) {
    for (let index = 0; index < row.length; index += channels) {
      rgb.set(row.subarray(index, index + 3), out)
      out += 3
    }
  }
  return { width, height, rgb }
}

/** Counts pixels exceeding `tolerance` in any channel across two equal-sized images and records the peak channel delta. */
export function shotDifference(a: Pixels, b: Pixels, tolerance = TOLERANCE): ShotDifference {
  let differing = 0
  let largest = 0
  for (let index = 0; index < a.rgb.length; index += 3) {
    let difference = 0
    for (let channel = 0; channel < 3; channel++) {
      const distance = Math.abs((a.rgb[index + channel] ?? 0) - (b.rgb[index + channel] ?? 0))
      difference = Math.max(difference, distance)
    }
    largest = Math.max(largest, difference)
    if (difference > tolerance) differing++
  }
  return { differing, largest }
}

async function readShotNames(folder: string): Promise<string[]> {
  let names: string[]
  try {
    names = await readdir(join(folder, 'shots'))
  } catch {
    return []
  }
  return names.filter(name => name.endsWith('.png')).sort()
}

function listing(names: readonly string[]): string {
  return `[${names.map(name => `'${name}'`).join(', ')}]`
}

export async function comparisonProblems(
  folders: readonly string[],
  print: (line: string) => void = console.log,
): Promise<string[]> {
  const problems: string[] = []
  const [first, ...others] = folders
  if (first === undefined) return ['no folder to compare']
  const names = await readShotNames(first)
  if (names.length === 0) problems.push(`${first} has no shots`)
  for (const folder of others) {
    const otherNames = await readShotNames(folder)
    if (listing(otherNames) !== listing(names)) {
      problems.push(`${folder} has shots ${listing(otherNames)}, ${first} has ${listing(names)}`)
    }
  }
  for (const name of names) {
    const reference = pixelsFromPng(await readFile(join(first, 'shots', name)))
    for (const folder of others) {
      let bytes: Uint8Array
      try {
        bytes = await readFile(join(folder, 'shots', name))
      } catch {
        continue
      }
      const other = pixelsFromPng(bytes)
      if (other.width !== reference.width || other.height !== reference.height) {
        problems.push(
          `${name}: ${folder} is ${other.width}×${other.height}, ` +
            `${first} is ${reference.width}×${reference.height}`,
        )
        continue
      }
      const difference = shotDifference(reference, other)
      print(
        `compare-exports: ${name}: ${basename(first)} against ${basename(folder)}: ` +
          `${difference.differing} pixels beyond ${TOLERANCE}, largest difference ${difference.largest}`,
      )
      if (difference.differing > 0) {
        problems.push(
          `${name}: ${difference.differing} pixels of ${folder} differ from ${first} by more than ` +
            `${TOLERANCE} (up to ${difference.largest})`,
        )
      }
    }
  }
  return problems
}
