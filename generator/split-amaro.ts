// node generator/split-amaro.ts <amaro package folder> <output folder>
// Splits amaro's dist/index.js into the glue the runtime compiles (amaro.js, with its inlined wasm's base64 literal
// emptied) and the wasm itself (amaro.wasm), so nothing decodes base64 at run time. src/v8/type_stripper.cpp's prelude
// hands the glue the wasm's bytes when it calls Buffer.from.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [packageFolder, outputFolder] = process.argv.slice(2)
if (packageFolder === undefined || outputFolder === undefined) {
  console.error('usage: node generator/split-amaro.ts <amaro package folder> <output folder>')
  process.exit(2)
}

const MARKER = 'Buffer2.from("'
const glue = readFileSync(join(packageFolder, 'dist/index.js'), 'utf8')
const start = glue.indexOf(MARKER)
const end = start < 0 ? -1 : glue.indexOf('"', start + MARKER.length)
if (start < 0 || end < 0 || glue.indexOf(MARKER, end) >= 0)
  throw new Error(
    `${packageFolder}/dist/index.js does not hold exactly one ${MARKER}<base64>" (a new amaro release changed its bundling): src/v8/type_stripper.cpp and this script need updating`,
  )
const wasm = Buffer.from(glue.slice(start + MARKER.length, end), 'base64')
if (wasm.subarray(0, 4).toString('latin1') !== '\0asm')
  throw new Error(`${packageFolder}/dist/index.js: the text after ${MARKER} is not a wasm module`)

mkdirSync(outputFolder, { recursive: true })
writeFileSync(join(outputFolder, 'amaro.js'), glue.slice(0, start + MARKER.length) + glue.slice(end))
writeFileSync(join(outputFolder, 'amaro.wasm'), wasm)
writeFileSync(join(outputFolder, 'LICENSE'), readFileSync(join(packageFolder, 'LICENSE.md')))
writeFileSync(join(outputFolder, 'LICENSE-swc'), readFileSync(join(packageFolder, 'dist/LICENSE')))
// Godot neither scans nor exports the folder.
writeFileSync(join(outputFolder, '.gdignore'), '')
