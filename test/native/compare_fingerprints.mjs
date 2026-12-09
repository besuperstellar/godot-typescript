// GODOT=<godot> node --no-warnings test/native/compare_fingerprints.mjs
// Compares the extension's module fingerprints with the pinned amaro package's: for every .ts in test/, examples/ and
// generator/, the fingerprint an export writes beside the module must be the SHA-256 of fingerprint_text
// (src/v8/pack_export.cpp) over the package's transformSync(source, { mode: 'transform' }), run by this Node, as the
// extension runs it in V8. Also checks which edits keep a fingerprint, in both:
// comments, whitespace and types do; a changed literal's spelling, a changed expression and a line break after return
// don't. The extension's come from an Android pack export of a scratch project holding copies of the files, with every
// module in typescript/modules/expected_to_fail, so none is evaluated. Needs the addon `make` builds, and the amaro
// package its build extracted. Exits 1 on a difference.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'

const EXTENSION = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const GODOT = process.env.GODOT ?? 'godot'
const FOLDERS = ['test', 'examples', 'generator']

const amaroVersion = /set\(AMARO_VERSION "([^"]+)"\)/.exec(readFileSync(join(EXTENSION, 'cmake/engine_v8.cmake'), 'utf8'))?.[1]
if (amaroVersion === undefined) {
  console.error('compare_fingerprints: no AMARO_VERSION in cmake/engine_v8.cmake')
  process.exit(1)
}
// The package this computer's CMake build extracted (cmake/engine_v8.cmake, AMARO_PACKAGE). Node's bundled amaro can
// be another version.
const HOST_BUILD = join(EXTENSION, 'build/intermediate/cmake', process.platform === 'darwin' ? 'macos' : 'linux')
const amaro = createRequire(import.meta.url)(join(HOST_BUILD, `amaro-${amaroVersion}`, 'package/dist/index.js'))

const fingerprintOf = (source) =>
  createHash('sha256')
    .update(`amaro ${amaroVersion}\n${amaro.transformSync(source, { mode: 'transform' }).code}`)
    .digest('hex')

// The addon's links and installs hold only the extension's own .d.ts files.
const sources = FOLDERS.flatMap((folder) =>
  readdirSync(join(EXTENSION, folder), { recursive: true })
    .map((name) => join(folder, String(name)))
    .filter((path) => path.endsWith('.ts') && !path.endsWith('.d.ts') && !path.includes('node_modules') && !path.includes('addons/typescript/')),
).sort()

const BASE = `type Speed = number;
export function scaled(x: number): number {
  return x * 2;
}
export function one(): number | undefined {
  return 1;
}
export const label = "a";
export const big = 1000;
`
// Each edit of BASE, and whether its fingerprint stays BASE's.
const EDITS = [
  ['with comments', true, BASE.replace('export function scaled', '// Doubles.\n/** x, doubled */\nexport function scaled')],
  ['other whitespace and line breaks', true, BASE.replace('return x * 2;', 'return x   *\n    2;').replace('\n}', '  \n\n}')],
  ['a type edit', true, BASE.replace('scaled(x: number)', 'scaled(x: Speed)')],
  ["'a' for \"a\"", false, BASE.replace('"a"', "'a'")],
  ['1_000 for 1000', false, BASE.replace('1000', '1_000')],
  ['return and 1 on two lines', false, BASE.replace('return 1;', 'return\n  1;')],
  ['x * 3 for x * 2', false, BASE.replace('x * 2', 'x * 3')],
]
const modules = new Map(sources.map((path) => [`res://sources/${path}`, readFileSync(join(EXTENSION, path), 'utf8')]))
modules.set('res://edits/base.ts', BASE)
EDITS.forEach(([, , text], index) => modules.set(`res://edits/edit-${index}.ts`, text))

const scratch = mkdtempSync(join(tmpdir(), 'compare-fingerprints-'))
try {
  const project = join(scratch, 'project')
  for (const [path, text] of modules) {
    const file = join(project, path.slice('res://'.length))
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  mkdirSync(join(project, 'addons'))
  symlinkSync(join(EXTENSION, 'build/addon'), join(project, 'addons/typescript'), 'dir')
  // Godot 4.7.2 crashes on exit from the first run that finds the extension (test/import.sh).
  mkdirSync(join(project, '.godot'))
  writeFileSync(join(project, '.godot/extension_list.cfg'), 'res://addons/typescript/typescript.gdextension\n')
  const failing = [...modules.keys()].map((path) => JSON.stringify(path)).join(', ')
  writeFileSync(
    join(project, 'project.godot'),
    `config_version=5\n\n[application]\n\nconfig/name="compare-fingerprints"\n\n[typescript]\n\nmodules/expected_to_fail=PackedStringArray(${failing})\n`,
  )
  writeFileSync(
    join(project, 'export_presets.cfg'),
    `[preset.0]\n\nname="Android"\nplatform="Android"\nrunnable=false\nexport_filter="all_resources"\ninclude_filter=""\nexclude_filter="addons/*"\n\n` +
      `[preset.0.options]\n\ngradle_build/use_gradle_build=false\narchitectures/arm64-v8a=true\npackage/unique_name="com.adaptivelearninglabs.typescript.fingerprints"\n`,
  )
  const run = (...args) => {
    const ran = spawnSync(GODOT, ['--headless', '--path', project, ...args], { encoding: 'utf8', timeout: 600_000 })
    if (ran.status !== 0) {
      console.error(`compare_fingerprints: godot ${args.join(' ')} exited ${ran.status}\n${(ran.stdout + ran.stderr).slice(-4000)}`)
      process.exit(1)
    }
  }
  run('--import')
  const pack = join(scratch, 'fingerprints.zip')
  run('--export-pack', 'Android', pack)
  const exported = zipEntries(readFileSync(pack))
  const extensionFingerprint = (path) => exported.get(`.godot/typescript/fingerprints/${path.slice('res://'.length)}`)?.toString('utf8')

  const different = []
  for (const [path, text] of modules) {
    const extension = extensionFingerprint(path)
    if (extension === undefined) different.push(`${path}: the export holds no fingerprint`)
    else if (extension !== fingerprintOf(text)) different.push(`${path}: the extension's fingerprint isn't the package's`)
  }
  EDITS.forEach(([name, same], index) => {
    const edit = `res://edits/edit-${index}.ts`
    const keeps = extensionFingerprint(edit) === extensionFingerprint('res://edits/base.ts')
    if (keeps !== same) different.push(`${name}: the fingerprint ${keeps ? 'stays' : 'changes'}, and should ${same ? 'stay' : 'change'}`)
  })
  console.log(`compare_fingerprints: amaro ${amaroVersion}: ${modules.size - different.length}/${modules.size} modules and ${EDITS.length} edits as the package's`)
  for (const line of different) console.log(`  ${line}`)
  process.exitCode = different.length === 0 ? 0 : 1
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

// A zip's entries by name, read through its central directory, which holds each entry's size even when the entry's
// own header defers it to after the data.
function zipEntries(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  const count = zip.readUInt16LE(end + 10)
  let at = zip.readUInt32LE(end + 16)
  const entries = new Map()
  for (let index = 0; index < count; index += 1) {
    const method = zip.readUInt16LE(at + 10)
    const compressedSize = zip.readUInt32LE(at + 20)
    const nameLength = zip.readUInt16LE(at + 28)
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength)
    const local = zip.readUInt32LE(at + 42)
    const data = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    const stored = zip.subarray(data, data + compressedSize)
    entries.set(name, method === 0 ? stored : inflateRawSync(stored))
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  return entries
}
