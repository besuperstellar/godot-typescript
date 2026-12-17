// Encodes test PNGs with selectable PNG row filters and headers.
import { crc32, deflateSync } from 'node:zlib'
import { PNG_SIGNATURE, paeth } from './compare-exports.ts'
import { BACKGROUND, PLAYER, type Rgb } from './run-logs.ts'

export type PngOptions = { channels?: 3 | 4; kind?: number; depth?: number; interlace?: number }

function chunk(kind: string, body: Uint8Array): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write(kind, 4, 'latin1')
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0)
  return Buffer.concat([head, body, tail])
}

function filtered(row: Uint8Array, previous: Uint8Array, kind: number, channels: number): Buffer {
  const out = Buffer.alloc(row.length + 1)
  out[0] = kind
  row.forEach((value, index) => {
    const left = index >= channels ? (row[index - channels] ?? 0) : 0
    const above = previous[index] ?? 0
    const upperLeft = index >= channels ? (previous[index - channels] ?? 0) : 0
    const predictors = [
      0,
      left,
      above,
      Math.floor((left + above) / 2),
      paeth(left, above, upperLeft),
    ]
    out[index + 1] = (value - (predictors[kind] ?? 0)) & 0xff
  })
  return out
}

/**
 * Encodes `rows` as an 8-bit RGB or RGBA PNG using filter `kind` (0..4); `depth` and `interlace`
 * override IHDR fields to test decoder rejections.
 */
export function encodePng(
  width: number,
  height: number,
  rows: readonly Uint8Array[],
  options: PngOptions = {},
): Buffer {
  const { channels = 3, kind = 0, depth = 8, interlace = 0 } = options
  const data: Buffer[] = []
  let previous: Uint8Array = new Uint8Array(width * channels)
  for (const row of rows) {
    data.push(filtered(row, previous, kind, channels))
    previous = row
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([depth, channels === 3 ? 2 : 6, 0, 0, interlace], 8)
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(data))),
    chunk('IEND', new Uint8Array()),
  ])
}

/** Renders a synthetic 320x180 hello-game frame with the player at cell `[column, row]` and the goal at `[4, 6]`. */
export function encodeHelloScreen(player: readonly [number, number], goalColour: Rgb): Buffer {
  const [column, row] = player
  const rows: Uint8Array[] = []
  for (let y = 0; y < 180; y++) {
    const pixels: number[] = []
    for (let x = 0; x < 320; x++) {
      const inPlayer =
        column * 20 + 4 <= x && x < column * 20 + 16 && row * 20 + 4 <= y && y < row * 20 + 16
      const inGoal = x >= 80 && x < 100 && y >= 120 && y < 140
      pixels.push(...(inPlayer ? PLAYER : inGoal ? goalColour : BACKGROUND))
    }
    rows.push(Uint8Array.from(pixels))
  }
  return encodePng(320, 180, rows)
}
