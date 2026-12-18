// Verifies exported packs, import-closure discovery, main-build fingerprints, and mounted add-on
// packs. Uses pack-only Android exports (--export-pack) so the checks run on any host without the
// Android SDK or export templates. Must run after test/import.sh so .godot/extension_list.cfg
// already exists (avoiding Godot 4.7.2's first-import exit crash).
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  extractZipEntry,
  fileSource,
  readZipEntries,
  readZipEntryBytes,
} from '@besuperstellar/stellar-build/archives'
import { z } from 'zod'
import { fingerprintedModules, moduleProblems } from '../../tools/checks/apk-typescript.ts'
import { ADDON, EXTENSION, PRESET_NAMES, PROJECT } from './export-presets.ts'
import { type GodotRunResult, godot, runGodot } from './godot-runs.ts'
import { editorExitProblems } from './run-logs.ts'

const OUTPUT = join(EXTENSION, 'build', 'intermediate', 'test-exports', 'pack')
const SOURCES = join(PROJECT, 'src')
// Directory excluded by project.godot's typescript/modules/exclude.
const EXCLUDED = join(SOURCES, 'excluded')
const REFUSED = join(SOURCES, 'export-check-refused.ts')
const REFUSED_LINES = [
  '// Written by test/export/check.ts, which deletes it.',
  'export const before = 1;',
  'enum Refused { A }',
  '',
]
const REFUSED_POSITION = 'res://src/export-check-refused.ts:3:1: '
const DECLARATIONS = '.godot/typescript/declarations.json'
const DEPENDENCY_SCAN = join(PROJECT, '.godot', 'typescript', 'dependency-scan.json')
const FILESYSTEM_CACHE = join(PROJECT, '.godot', 'editor', 'filesystem_cache10')
// Queue written by EditorFileSystem::update_file for re-scan on next editor startup.
const FILESYSTEM_UPDATE = join(PROJECT, '.godot', 'editor', 'filesystem_update4')
const DEPENDENCIES = 'src/dependencies/'
// Static import closure of lists-its-imports.ts and of the worker module it names, minus by-path.ts (excluded by the
// "Selected scene" preset).
const SELECTED_SCENE_MODULES = [
  'imported/imported-statically.ts',
  ...[
    'cycle-a.ts',
    'cycle-b.ts',
    'helper.ts',
    'lists-its-imports.ts',
    'reexported.ts',
    'started.worker.ts',
  ].map(name => DEPENDENCIES + name),
]
const TS_PLUGIN = 'addons/ts_plugin/'
const TS_PLUGIN_EXPORT_BEGIN = '[ts-plugin] _export_begin preset "Android" custom features ""'
const TYPESCRIPT_FILES = '.godot/typescript/'
const MAIN_BUILD_FINGERPRINTS = join(PROJECT, '.godot', 'typescript', 'main-builds', 'Android.json')
const MAIN_BUILD_FINGERPRINTS_FORMAT = 'godot-typescript-main-build-fingerprints/1'
const PACK_MODULES = [
  'pack/pack.worker.ts',
  'pack/sibling.ts',
  'pack/thing-data.ts',
  'pack/thing.ts',
]
const PACK_WORKER = 'pack/pack.worker.ts'
// Main-build modules transitively imported by pack/pack.worker.ts.
const PACK_WORKER_RELIES_ON = ['res://src/packs/shared-base.ts']
// Main-build worker module expected in full exports.
const WORKER_MODULE = 'src/workers/probe.worker.ts'
// Temporary invalid worker fixtures written into SOURCES and cleaned up by removeWritten.
const REFUSED_WORKERS: Readonly<Record<string, string>> = {
  'export-check-imports-godot.worker.ts':
    "import { helper } from './export-check-imports-godot.ts';\n\npostMessage(helper);\n",
  'export-check-imports-godot.ts':
    "import { Node } from 'godot';\n\nexport const helper = String(Node);\n",
  'export-check-imports-a-worker.worker.ts': "import './workers/single.worker.ts';\n",
}
// Main-build modules transitively imported by pack/thing.ts (via res://, relative path, and typescript/imports).
const PACK_RELIES_ON = [
  'res://imported/imported-statically.ts',
  'res://src/packs/relative.ts',
  'res://src/packs/shared-base.ts',
  'res://src/packs/shared.ts',
]
const SHARED = join(SOURCES, 'packs', 'shared.ts')
// Edited temporarily in checkMountedPack so "mounted_pieces" exists only in the pack's declarations.
const RENAMED_IN_MOUNTED_PACK = [
  join(PROJECT, 'pack', 'thing-data.ts'),
  join(PROJECT, 'pack', 'thing.tscn'),
]
const MOUNT_PROBE = 'res://src/packs/mount-probe.tscn'
const MISSING_IMPORT_WARNING =
  "TypeScript: res://broken-imports/missing.ts doesn't exist, and " +
  'res://broken-imports/imports-missing-and-excluded.ts imports it: the export leaves it out'
const RUN_SECONDS = 300

const DeclarationsSchema = z.looseObject({
  stripped_at_export: z.unknown().optional(),
  modules: z.unknown().optional(),
  scripts: z.record(z.string(), z.unknown()),
  failed: z.record(z.string(), z.unknown()),
})
const FingerprintsSchema = z.looseObject({
  format: z.unknown().optional(),
  layer: z.unknown().optional(),
  settings: z.unknown().optional(),
  modules: z.record(z.string(), z.string()),
})
const PackEntrySchema = z.looseObject({
  script: z.looseObject({}).optional(),
  relies_on: z.record(z.string(), z.string()),
  worker: z.boolean().optional(),
})

/** Aborts checkExports after logging a FAIL line while letting try/finally blocks restore mutated project files. */
export class CheckFailed extends Error {}

function fail(name: string, detail = ''): never {
  console.log(`FAIL export: ${name}`)
  if (detail !== '') console.log(detail)
  throw new CheckFailed(name)
}

function expect(name: string, condition: boolean, detail = ''): void {
  if (!condition) fail(name, detail)
  console.log(`ok export: ${name}`)
}

function outputTail(ran: GodotRunResult): string {
  return ran.lines.join('\n').slice(-4000)
}

async function runCaptured(args: string[], cwd?: string): Promise<GodotRunResult> {
  const ran = await runGodot({ command: [godot(), ...args], cwd, timeoutSeconds: RUN_SECONDS })
  if (ran.ending === 'timed-out') {
    fail(`godot ${args.join(' ')} ends within ${RUN_SECONDS} s`, outputTail(ran))
  }
  return ran
}

function expectCleanExit(name: string, ran: GodotRunResult): void {
  const problems = editorExitProblems(ran.lines)
  expect(
    `${name}: the editor exits with no object outliving its EditorSettings`,
    problems.length === 0,
    problems.join('\n'),
  )
}

async function exportPack(path: string, preset = PRESET_NAMES.android): Promise<GodotRunResult> {
  await rm(path, { force: true })
  const ran = await runCaptured(['--headless', '--path', PROJECT, '--export-pack', preset, path])
  expectCleanExit(`the ${preset} pack to ${basename(path)}`, ran)
  return ran
}

type ZipContents = { names: Set<string>; read: (name: string) => Promise<Uint8Array> }

async function readZip(
  path: string,
): Promise<ZipContents & { extract: (name: string, to: string) => Promise<void> }> {
  const source = await fileSource(path)
  const entries = new Map((await readZipEntries(source)).map(entry => [entry.name, entry]))
  const entry = (name: string) => {
    const found = entries.get(name)
    if (found === undefined) throw new Error(`${path} holds no ${name}`)
    return found
  }
  return {
    names: new Set(entries.keys()),
    read: name => readZipEntryBytes(source, entry(name)),
    extract: async (name, to) => {
      await mkdir(dirname(to), { recursive: true })
      await extractZipEntry(source, entry(name), to)
    },
  }
}

async function readJson<T>(zip: ZipContents, name: string, schema: z.ZodType<T>): Promise<T> {
  return schema.parse(JSON.parse(new TextDecoder().decode(await zip.read(name))))
}

async function amaroPackage(): Promise<{ version: string; folder: string }> {
  const cmake = await readFile(join(EXTENSION, 'cmake', 'engine_v8.cmake'), 'utf8')
  const version = /set\(AMARO_VERSION "([^"]+)"\)/.exec(cmake)?.[1]
  if (version === undefined) fail('no AMARO_VERSION in cmake/engine_v8.cmake')
  // CMake extracts amaro under the host preset's build directory.
  const preset = process.platform === 'darwin' ? 'macos' : 'linux'
  const folder = join(
    EXTENSION,
    'build',
    'intermediate',
    'cmake',
    preset,
    `amaro-${version}`,
    'package',
  )
  return { version, folder }
}

async function removeWritten(): Promise<void> {
  for (const name of await readdir(SOURCES)) {
    if (name.startsWith('export-check-')) await unlink(join(SOURCES, name))
  }
}

/** Lists files under `folder` as sorted POSIX paths relative to PROJECT. */
async function projectFiles(folder: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isFile())
      files.push(relative(PROJECT, join(entry.parentPath, entry.name)).split(sep).join('/'))
  }
  return files.sort()
}

async function checkContents(pack: string): Promise<void> {
  const excluded = `${relative(PROJECT, EXCLUDED).split(sep).join('/')}/`
  const sources = (await projectFiles(SOURCES)).filter(
    path => path.endsWith('.ts') && !path.endsWith('.d.ts') && !path.startsWith(excluded),
  )
  const zip = await readZip(pack)
  const names = [...zip.names]
  const missing = sources.filter(source => !zip.names.has(source))
  expect(
    `each of the ${sources.length} .ts files under its own path`,
    missing.length === 0,
    missing.join('\n'),
  )
  expect('no .ts.remap', !names.some(name => name.endsWith('.ts.remap')))
  expect(
    'no .js of the project, test/src/stray/not-a-script.js included',
    !names.some(name => name.startsWith('src/') && name.endsWith('.js')),
  )
  expect('no .d.ts', !names.some(name => name.endsWith('.d.ts')))
  expect(
    `a worker module (${WORKER_MODULE}), with its fingerprint`,
    zip.names.has(WORKER_MODULE) &&
      zip.names.has(`${TYPESCRIPT_FILES}fingerprints/${WORKER_MODULE}`),
  )
  expect('no tsconfig.json', !names.some(name => name.split('/').at(-1) === 'tsconfig.json'))
  expect('no amaro', !names.some(name => name.split('/').slice(0, -1).includes('amaro')))
  const plugin = names.filter(name => name.startsWith(TS_PLUGIN))
  expect(
    `nothing under ${TS_PLUGIN}, which the preset's exclude filter leaves out`,
    plugin.length === 0,
    plugin.join('\n'),
  )
  const excludedNames = names.filter(name => name.startsWith(excluded))
  expect(
    `no .ts typescript/modules/exclude leaves out (${excluded})`,
    excludedNames.length === 0,
    excludedNames.join('\n'),
  )
  expect('the declarations file', zip.names.has(DECLARATIONS))
  const declarations = await readJson(zip, DECLARATIONS, DeclarationsSchema)
  expect(
    'the declarations file is marked stripped_at_export',
    declarations.stripped_at_export === true,
  )
  expect(
    'it lists no modules: the fingerprint files record what the export shipped',
    !('modules' in declarations),
    JSON.stringify(declarations.modules)?.slice(0, 400),
  )
  const listed = [...Object.keys(declarations.scripts), ...Object.keys(declarations.failed)].filter(
    path => path.startsWith(`res://${excluded}`),
  )
  expect('the declarations file lists no excluded .ts', listed.length === 0, listed.join('\n'))
  const extracted = await mkdtemp(join(tmpdir(), 'export-check-'))
  try {
    for (const name of names) {
      if (name.startsWith('src/') && name.endsWith('.ts'))
        await zip.extract(name, join(extracted, name))
    }
    const amaro = await amaroPackage()
    const compared = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, 'compare-with-node.mjs'),
        amaro.folder,
        SOURCES,
        join(extracted, 'src'),
      ],
      { encoding: 'utf8' },
    )
    process.stdout.write(compared.stdout)
    expect(
      `each .ts equals amaro ${amaro.version}'s strip-only output of its source`,
      compared.status === 0,
      compared.stderr,
    )
  } finally {
    await rm(extracted, { recursive: true, force: true })
  }
}

/** Applies tools/checks/apk-typescript.ts's module checks at root `""` (.zip packs store res:// files at root, not assets/). */
async function checkModuleProblems(pack: string): Promise<void> {
  const zip = await readZip(pack)
  const declarations = zip.names.has(DECLARATIONS)
    ? new TextDecoder().decode(await zip.read(DECLARATIONS))
    : ''
  const problems = moduleProblems(zip.names, declarations, '')
  const modules = fingerprintedModules(zip.names, '').length
  expect(
    `tools/checks/apk-typescript.ts finds each of its ${modules} fingerprinted modules, and no other .ts`,
    modules > 0 && problems.length === 0,
    problems.join('\n'),
  )
}

async function runExported(
  main: string,
  scene: string,
  ...userArguments: string[]
): Promise<GodotRunResult> {
  // Godot falls back to cwd for res:// files absent from --main-pack; expose only addons/typescript there.
  const folder = await mkdtemp(join(tmpdir(), 'export-check-run-'))
  try {
    await mkdir(join(folder, 'addons'))
    await symlink(ADDON, join(folder, 'addons', 'typescript'), 'dir')
    return await runCaptured(
      ['--headless', '--main-pack', main, scene, '--', ...userArguments],
      folder,
    )
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

async function checkExportedRun(pack: string): Promise<void> {
  const ran = await runExported(pack, 'res://threads/probe.tscn', '--mode=cold', '--case=exported')
  const ended = ran.lines.some(line => /^\[threads\] end passed=[0-9]+ failed=0$/.test(line))
  const failed = ran.lines.filter(line => line.startsWith('[threads] FAIL')).join('\n')
  expect(
    'the exported pack answers a background load from its declarations file',
    ran.status === 0 && ended,
    failed || outputTail(ran),
  )
}

async function checkRefused(): Promise<void> {
  try {
    await writeFile(REFUSED, REFUSED_LINES.join('\n'))
    const refused = join(OUTPUT, 'refused.zip')
    const exported = await exportPack(refused)
    expect(
      'an export with a refused .ts exits non-zero',
      exported.status !== 0,
      outputTail(exported),
    )
    expect(
      'it names the refused file, line and column',
      exported.lines.join('\n').includes(REFUSED_POSITION),
      outputTail(exported),
    )
    expect('it leaves nothing at its path', !existsSync(refused))
  } finally {
    await removeWritten()
  }
}

// Verifies that exports fail naming the import chain when a worker reaches 'godot' or another worker.
async function checkRefusedWorkers(): Promise<void> {
  try {
    for (const [name, text] of Object.entries(REFUSED_WORKERS))
      await writeFile(join(SOURCES, name), text)
    const refused = join(OUTPUT, 'refused-workers.zip')
    const exported = await exportPack(refused)
    const output = exported.lines.join('\n')
    expect(
      'an export with a worker module reaching godot or another worker module exits non-zero, leaving nothing at its path',
      exported.status !== 0 && !existsSync(refused),
      outputTail(exported),
    )
    expect(
      'it names the imports that reach godot',
      output.includes(
        'res://src/export-check-imports-godot.worker.ts imports res://src/export-check-imports-godot.ts, which ' +
          "imports 'godot': a worker's modules can't import 'godot'",
      ),
      outputTail(exported),
    )
    expect(
      'and the import of a worker module',
      output.includes(
        'res://src/export-check-imports-a-worker.worker.ts imports res://src/workers/single.worker.ts: ' +
          "a worker's modules can't import a worker's module",
      ),
      outputTail(exported),
    )
  } finally {
    await removeWritten()
  }
}

async function packedScripts(pack: string): Promise<string[]> {
  return [...(await readZip(pack)).names]
    .filter(name => name.endsWith('.ts') && !name.startsWith(TYPESCRIPT_FILES))
    .sort()
}

async function checkFingerprints(pack: string): Promise<Record<string, string>> {
  const beside = join(dirname(pack), `${basename(pack, '.zip')}.typescript-fingerprints.json`)
  const isFile = async (path: string) => (await stat(path).catch(() => null))?.isFile() === true
  expect(
    'the main export writes its fingerprints file beside it and into the project',
    (await isFile(beside)) && (await isFile(MAIN_BUILD_FINGERPRINTS)),
  )
  const besideBytes = await readFile(beside)
  expect('the two copies are the same', besideBytes.equals(await readFile(MAIN_BUILD_FINGERPRINTS)))
  const fingerprints = FingerprintsSchema.parse(JSON.parse(besideBytes.toString('utf8')))
  expect(
    "the file is stamped with its format and this build's hashes",
    fingerprints.format === MAIN_BUILD_FINGERPRINTS_FORMAT &&
      Boolean(fingerprints.layer) &&
      Boolean(fingerprints.settings),
    JSON.stringify(fingerprints).slice(0, 400),
  )
  const modules = fingerprints.modules
  const exported = await packedScripts(pack)
  const listed = Object.keys(modules).sort()
  expect(
    'it lists each module the export holds',
    isDeepStrictEqual(
      listed,
      exported.map(name => `res://${name}`),
    ),
    `listed ${listed.slice(0, 5)}…\nexported ${exported.slice(0, 5)}…`,
  )
  expect(
    'it lists no module of res://pack/',
    !listed.some(module => module.startsWith('res://pack/')),
  )
  const zip = await readZip(pack)
  const unequal: string[] = []
  for (const name of exported) {
    const fingerprint = `${TYPESCRIPT_FILES}fingerprints/${name}`
    if (
      !zip.names.has(fingerprint) ||
      new TextDecoder().decode(await zip.read(fingerprint)) !== modules[`res://${name}`]
    ) {
      unequal.push(name)
    }
  }
  expect(
    "the pack holds each module's fingerprint beside it, the one the file lists",
    unequal.length === 0,
    unequal.join('\n'),
  )
  const fingerprintFolder = `${TYPESCRIPT_FILES}fingerprints/`
  const unshipped = [...zip.names].filter(
    name =>
      name.startsWith(fingerprintFolder) &&
      !exported.includes(name.slice(fingerprintFolder.length)),
  )
  expect(
    'it holds no fingerprint file without its module',
    unshipped.length === 0,
    unshipped.join('\n'),
  )
  expect(
    'each fingerprint is a SHA-256',
    Object.values(modules).every(fingerprint => /^[0-9a-f]{64}$/.test(fingerprint)),
  )
  return modules
}

async function expectPackRefused(
  name: string,
  preset: string,
  ...message: string[]
): Promise<void> {
  const refused = join(OUTPUT, 'refused-pack.zip')
  const exported = await exportPack(refused, preset)
  const output = exported.lines.join('\n')
  expect(
    `${name}: the pack export exits non-zero and leaves nothing at its path`,
    exported.status !== 0 && !existsSync(refused),
    outputTail(exported),
  )
  expect(
    `${name}: it says why and what to do`,
    message.every(part => output.includes(part)),
    outputTail(exported),
  )
}

async function checkPacks(main: string, mainFingerprints: Record<string, string>): Promise<void> {
  const pack = join(OUTPUT, 'pack.zip')
  const exported = await exportPack(pack, 'Pack')
  expect(
    'a pack of the main build exits 0',
    exported.status === 0 && existsSync(pack),
    outputTail(exported),
  )
  const scripts = await packedScripts(pack)
  expect(
    "it holds its own modules and none of the main build's",
    isDeepStrictEqual(scripts, PACK_MODULES),
    scripts.join('\n'),
  )
  const zip = await readZip(pack)
  expect(
    "it holds no declarations file, which would replace the main build's",
    !zip.names.has(DECLARATIONS),
  )
  const header = await readJson(zip, `${TYPESCRIPT_FILES}packs/pack.json`, DeclarationsSchema)
  const mainDeclarations = await readJson(await readZip(main), DECLARATIONS, z.looseObject({}))
  const stampKeys = ['format', 'layer', 'settings']
  const stamp = (declarations: Record<string, unknown>) => stampKeys.map(key => declarations[key])
  expect(
    "its header is a declarations file's stamp with no module list and no entry, marked stripped_at_export",
    isDeepStrictEqual(stamp(header), stamp(mainDeclarations)) &&
      header.stripped_at_export === true &&
      !('modules' in header) &&
      Object.keys(header.scripts).length === 0 &&
      Object.keys(header.failed).length === 0,
    JSON.stringify(header),
  )
  const entries = [...zip.names]
    .filter(name => name.startsWith(`${TYPESCRIPT_FILES}packs/pack/`))
    .sort()
  expect(
    'it holds one entry per module',
    isDeepStrictEqual(
      entries,
      PACK_MODULES.map(module => `${TYPESCRIPT_FILES}packs/pack/${module}.json`),
    ),
    entries.join('\n'),
  )
  const worker = await readJson(
    zip,
    `${TYPESCRIPT_FILES}packs/pack/${PACK_WORKER}.json`,
    PackEntrySchema,
  )
  expect(
    "a worker module's entry is marked worker, has no script, and holds the main modules it relies on",
    worker.worker === true &&
      worker.script === undefined &&
      isDeepStrictEqual(
        worker.relies_on,
        Object.fromEntries(PACK_WORKER_RELIES_ON.map(module => [module, mainFingerprints[module]])),
      ),
    JSON.stringify(worker),
  )
  const thing = await readJson(
    zip,
    `${TYPESCRIPT_FILES}packs/pack/pack/thing.ts.json`,
    PackEntrySchema,
  )
  expect(
    "a script's entry holds its declarations",
    thing.script !== undefined && 'declaration' in thing.script,
    JSON.stringify(thing).slice(0, 400),
  )
  expect(
    "and the main modules it relies on, through any number of imports, with the main build's fingerprints",
    isDeepStrictEqual(
      thing.relies_on,
      Object.fromEntries(PACK_RELIES_ON.map(module => [module, mainFingerprints[module]])),
    ),
    JSON.stringify(thing.relies_on),
  )
  const fingerprints = [...zip.names]
    .filter(name => name.startsWith(`${TYPESCRIPT_FILES}fingerprints/`))
    .sort()
  expect(
    "it holds no fingerprint file: only a main build's modules have one",
    fingerprints.length === 0,
    fingerprints.join('\n'),
  )
  expect(
    'a pack writes no fingerprints file',
    !existsSync(join(OUTPUT, 'pack.typescript-fingerprints.json')),
  )

  await expectPackRefused(
    'both pack options set',
    'Pack naming its main build twice',
    'typescript/pack/main_preset and typescript/pack/main_fingerprints are both set',
  )
  await expectPackRefused(
    'an import of a missing file',
    'Pack missing import',
    "res://pack/missing.ts doesn't exist, and res://pack/imports-missing.ts imports it: the pack can't carry it, " +
      "and the main build doesn't have it",
  )
  await expectPackRefused(
    "an import of a module the pack's preset excludes",
    'Pack excluding a module',
    "res://pack/thing.ts imports res://pack/sibling.ts, which the pack's preset excludes and the main build " +
      "doesn't have",
  )
  const recorded = await readFile(MAIN_BUILD_FINGERPRINTS)
  try {
    const stale = z.looseObject({}).parse(JSON.parse(recorded.toString('utf8')))
    await writeFile(MAIN_BUILD_FINGERPRINTS, JSON.stringify({ ...stale, layer: 'another build' }))
    await expectPackRefused(
      'a fingerprints file from another build',
      'Pack',
      'res://.godot/typescript/main-builds/Android.json was written by another build of the extension: export ' +
        'the main build again',
    )
    await unlink(MAIN_BUILD_FINGERPRINTS)
    await expectPackRefused(
      'no fingerprints file',
      'Pack',
      'no fingerprints file at res://.godot/typescript/main-builds/Android.json: export the preset Android first',
    )
  } finally {
    await writeFile(MAIN_BUILD_FINGERPRINTS, recorded)
  }
  const source = await readFile(SHARED, 'utf8')
  try {
    await writeFile(SHARED, `${source}export const changed = 1;\n`)
    await expectPackRefused(
      'a main module the pack relies on changed',
      'Pack',
      'res://src/packs/shared.ts, which ',
      "has changed since the main build: its fingerprint here isn't the one " +
        'res://.godot/typescript/main-builds/Android.json holds. Export the main build again, or export the pack ' +
        "from the main build's sources",
    )
    await writeFile(
      SHARED,
      "// A comment the main build's copy doesn't have.\n" +
        source.replace('export const token = { base };', 'export  const token = {\n\tbase,\n};'),
    )
    const reexported = await exportPack(pack, 'Pack')
    expect(
      "a change to only its comments and whitespace doesn't refuse the pack",
      reexported.status === 0 && existsSync(pack),
      outputTail(reexported),
    )
  } finally {
    await writeFile(SHARED, source)
  }
}

async function expectMountProbe(
  name: string,
  main: string,
  pack: string,
  ...userArguments: string[]
) {
  const ran = await runExported(main, MOUNT_PROBE, `--pack=${pack}`, ...userArguments)
  const ended = ran.lines.some(line =>
    /^\[typescript-test\] end passed=[0-9]+ failed=0$/.test(line),
  )
  const failed = ran.lines.filter(line => line.startsWith('FAIL ')).join('\n')
  expect(name, ran.status === 0 && ended, failed || outputTail(ran))
}

async function checkMountedPack(main: string): Promise<void> {
  const pack = join(OUTPUT, 'mounted', 'pack.zip')
  await mkdir(dirname(pack), { recursive: true })
  const originals = new Map<string, Buffer>()
  for (const path of RENAMED_IN_MOUNTED_PACK) originals.set(path, await readFile(path))
  try {
    for (const [path, text] of originals) {
      await writeFile(
        path,
        text.toString('latin1').replaceAll('pieces', 'mounted_pieces'),
        'latin1',
      )
    }
    const exported = await exportPack(pack, 'Pack')
    expect(
      'the pack with pieces renamed exits 0',
      exported.status === 0 && existsSync(pack),
      outputTail(exported),
    )
  } finally {
    for (const [path, text] of originals) await writeFile(path, text)
  }
  await expectMountProbe(
    "add_pack_modules adds the mounted pack's declarations and modules to its main build",
    main,
    pack,
  )

  const changedMain = join(OUTPUT, 'changed-main.zip')
  const source = await readFile(SHARED, 'utf8')
  const recorded = await readFile(MAIN_BUILD_FINGERPRINTS)
  try {
    await writeFile(SHARED, `${source}export const changed = 1;\n`)
    const exported = await exportPack(changedMain)
    expect(
      'a main build whose shared.ts changed exits 0',
      exported.status === 0 && existsSync(changedMain),
      outputTail(exported),
    )
  } finally {
    await writeFile(SHARED, source)
    await writeFile(MAIN_BUILD_FINGERPRINTS, recorded)
  }
  await expectMountProbe(
    'add_pack_modules refuses the pack in a main build whose shared.ts changed, and merges nothing',
    changedMain,
    pack,
    '--refused-by=res://src/packs/shared.ts',
  )
}

/**
 * Clears the dependency column (field 8) on every .ts entry in Godot's filesystem_cache10 text,
 * simulating a cache written before dependency reporting existed (Godot reuses cached lines while
 * mtimes match).
 */
function cacheWithoutDependencies(cache: string): string {
  const lines = cache.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return `${lines
    .map(line => {
      const fields = line.split('::')
      if (!line.startsWith('::') && fields[0]?.endsWith('.ts') && fields.length === 9)
        fields[8] = ''
      return fields.join('::')
    })
    .join('\n')}\n`
}

/** Parses `res://<path>`'s dependency list from Godot's filesystem_cache10 text, or null if absent. */
function cachedDependencies(cache: string, path: string): string[] | null {
  let folder = ''
  for (const line of cache.split('\n')) {
    const fields = line.split('::')
    if (line.startsWith('::')) folder = fields[1] ?? ''
    else if (folder + fields[0] === `res://${path}` && fields.length === 9) {
      return (fields[8] ?? '').split('<>').filter(dependency => dependency !== '')
    }
  }
  return null
}

async function emptyCachedDependencies(): Promise<void> {
  await writeFile(
    FILESYSTEM_CACHE,
    cacheWithoutDependencies(await readFile(FILESYSTEM_CACHE, 'utf8')),
  )
}

async function checkScenePacks(): Promise<void> {
  const selected = join(OUTPUT, 'selected-scene.zip')
  let exported = await exportPack(selected, 'Selected scene')
  expect(
    'a pack of one scene exits 0',
    exported.status === 0 && existsSync(selected),
    outputTail(exported),
  )
  let scripts = await packedScripts(selected)
  expect(
    "it holds the scene's script and every module the script imports, through a cycle and typescript/imports, " +
      "and none the preset's exclude filter names or the script imports only as a type or with import()",
    isDeepStrictEqual(scripts, SELECTED_SCENE_MODULES),
    scripts.join('\n'),
  )
  await emptyCachedDependencies()
  exported = await exportPack(selected, 'Selected scene')
  scripts = existsSync(selected) ? await packedScripts(selected) : []
  expect(
    "with every .ts's cached dependencies empty, the pack holds the same modules",
    exported.status === 0 && isDeepStrictEqual(scripts, SELECTED_SCENE_MODULES),
    existsSync(selected) ? scripts.join('\n') : outputTail(exported),
  )
  const missing = join(OUTPUT, 'missing-import.zip')
  exported = await exportPack(missing, 'Missing import')
  expect(
    'a pack whose script imports a missing file exits 0',
    exported.status === 0 && existsSync(missing),
    outputTail(exported),
  )
  scripts = await packedScripts(missing)
  expect(
    'it holds the script and the module it imports, and neither the missing file nor the excluded one',
    isDeepStrictEqual(scripts, [
      'broken-imports/imports-missing-and-excluded.ts',
      `${DEPENDENCIES}helper.ts`,
    ]),
    scripts.join('\n'),
  )
  expect(
    'it warns that the missing file is left out, naming its importer',
    exported.lines.join('\n').includes(MISSING_IMPORT_WARNING),
    outputTail(exported),
  )
}

/**
 * Simulates upgrading across a dependency-scanner change by deleting dependency-scan.json: the
 * first editor run queues every .ts for re-scan, and the second writes the refreshed imports into
 * filesystem_cache10.
 */
async function checkDependencyRefresh(): Promise<void> {
  await emptyCachedDependencies()
  await unlink(DEPENDENCY_SCAN)
  for (const start of ['first', 'second']) {
    const ran = await runCaptured([
      '--headless',
      '--editor',
      '--path',
      PROJECT,
      '--',
      '--write-declarations',
    ])
    expect(
      `the ${start} editor start after the dependency hash went exits 0`,
      ran.status === 0,
      outputTail(ran),
    )
    expectCleanExit(`the ${start} editor start after the dependency hash went`, ran)
    if (start === 'first') {
      expect('it writes dependency-scan.json', existsSync(DEPENDENCY_SCAN))
      expect(
        'and has Godot read the scripts again',
        existsSync(FILESYSTEM_UPDATE) &&
          (await readFile(FILESYSTEM_UPDATE, 'utf8')).includes(
            'res://src/dependencies/lists-its-imports.ts',
          ),
      )
    }
  }
  const path = `${DEPENDENCIES}lists-its-imports.ts`
  const dependencies = cachedDependencies(await readFile(FILESYSTEM_CACHE, 'utf8'), path)
  if (dependencies === null) fail(`Godot's file-system cache has no line for res://${path}`)
  expect(
    "Godot's cache then holds a script's imports as its dependencies",
    isDeepStrictEqual(
      dependencies,
      [
        'imported/imported-statically.ts',
        `${DEPENDENCIES}by-path.ts`,
        `${DEPENDENCIES}cycle-a.ts`,
        `${DEPENDENCIES}helper.ts`,
        `${DEPENDENCIES}reexported.ts`,
        `${DEPENDENCIES}started.worker.ts`,
      ].map(module => `res://${module}`),
    ),
    JSON.stringify(dependencies),
  )
  expect(
    'and the second start, whose dependency hash matched, had Godot read nothing again',
    !existsSync(FILESYSTEM_UPDATE),
  )
}

export async function checkExports(): Promise<void> {
  await removeWritten()
  await mkdir(OUTPUT, { recursive: true })
  const pack = join(OUTPUT, 'test.zip')
  const exported = await exportPack(pack)
  expect('the export exits 0', exported.status === 0 && existsSync(pack), outputTail(exported))
  expect(
    'the TypeScript export plugin reads the preset as the export begins',
    exported.lines.includes(TS_PLUGIN_EXPORT_BEGIN),
    exported.lines.filter(line => line.startsWith('[ts-plugin]')).join('\n'),
  )
  await checkContents(pack)
  await checkModuleProblems(pack)
  const mainFingerprints = await checkFingerprints(pack)
  await checkExportedRun(pack)
  await checkRefused()
  await checkRefusedWorkers()
  await checkScenePacks()
  await checkPacks(pack, mainFingerprints)
  await checkMountedPack(pack)
  await checkDependencyRefresh()
}
