// Generates test/export_presets.cfg (committed to git and checked against exportPresets() by
// export-presets.test.ts). Regenerate after any preset change:
//   node test/export/export-presets-command.ts write
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { ToolFailure } from '../../tools/tool-failure.ts'

export const EXTENSION = resolve(import.meta.dirname, '../..')
export const PROJECT = join(EXTENSION, 'test')
// Built by make and symlinked at test/addons/typescript.
export const ADDON = join(EXTENSION, 'build', 'addon')
export const PRESETS_FILE = 'export_presets.cfg'

export type Target = 'android' | 'macos' | 'linux' | 'web'

export const PRESET_NAMES: Readonly<Record<Target, string>> = {
  android: 'Android',
  macos: 'macOS',
  linux: 'Linux',
  web: 'Web',
}
const TARGETS: readonly Target[] = ['android', 'macos', 'linux', 'web']
export const ANDROID_PACKAGE = 'com.adaptivelearninglabs.typescript.test'
const MACOS_BUNDLE_ID = 'com.adaptivelearninglabs.typescript.test'
const HOST_LIBRARIES: ReadonlyMap<string, string> = new Map([
  ['darwin', 'libtypescript.macos.arm64.dylib'],
  ['linux', 'libtypescript.linux.x64.so'],
])
// Mirrors a game's exclude_filter: strips other platforms' binaries, res://pack/ (exported
// separately by PACKS and WEB_PACKS), and the editor plugin at res://addons/ts_plugin/.
export const EXCLUDE_FILTERS: Readonly<Record<Target, string>> = {
  android:
    'addons/typescript/bin/*.dylib, addons/typescript/bin/*.linux.*, addons/typescript/bin/*.wasm, ' +
    'pack/*, addons/ts_plugin/*',
  macos: 'addons/typescript/bin/*.so, addons/typescript/bin/*.wasm, pack/*, addons/ts_plugin/*',
  linux:
    'addons/typescript/bin/*.dylib, addons/typescript/bin/*.android.*, addons/typescript/bin/*.wasm, ' +
    'pack/*, addons/ts_plugin/*',
  web: 'addons/typescript/bin/*.dylib, addons/typescript/bin/*.so, pack/*, addons/ts_plugin/*',
}

// arm64-only non-Gradle APK export, with INTERNET enabled so V8's inspector socket can listen on device.
const ANDROID_OPTIONS = `gradle_build/use_gradle_build=false
architectures/armeabi-v7a=false
architectures/arm64-v8a=true
architectures/x86=false
architectures/x86_64=false
package/unique_name="${ANDROID_PACKAGE}"
package/name="TypeScript test"
package/signed=true
permissions/internet=true
command_line/extra_args=""
`

// Godot's macOS export template contains only a universal binary, so architecture must be
// "universal" even though our dylib is arm64-only. Ad-hoc codesigning with
// disable-library-validation and allow-jit is required for V8 JIT under Apple's hardened runtime.
const MACOS_OPTIONS = `binary_format/architecture="universal"
application/bundle_identifier="${MACOS_BUNDLE_ID}"
application/min_macos_version_arm64="12.00"
codesign/codesign=3
codesign/identity="-"
codesign/entitlements/disable_library_validation=true
codesign/entitlements/allow_jit_code_execution=true
notarization/notarization=0
`

const LINUX_OPTIONS = `binary_format/architecture="x86_64"
binary_format/embed_pck=false
`

// Our web build is a single-threaded wasm32 side module; the web export plugin refuses threads=true or extensions=false.
const WEB_OPTIONS = `custom_template/debug=""
custom_template/release=""
variant/extensions_support=true
variant/thread_support=false
vram_texture_compression/for_desktop=true
vram_texture_compression/for_mobile=false
html/export_icon=false
html/custom_html_shell=""
html/head_include=""
html/canvas_resize_policy=2
html/focus_canvas_on_start=true
html/experimental_virtual_keyboard=false
progressive_web_app/enabled=false
`

type ScenePack = { scene: string; excludeFilter: string }
type MainBuildPack = ScenePack & { packOptions: string }

// Single-scene Android pack presets (needing no Android template) used to test import-closure discovery and exclusions.
const SCENE_PACKS: Readonly<Record<string, ScenePack>> = {
  'Selected scene': {
    scene: 'res://src/dependencies/lists-its-imports.tscn',
    excludeFilter: 'src/dependencies/by-path.ts',
  },
  'Missing import': {
    scene: 'res://broken-imports/imports-missing-and-excluded.tscn',
    excludeFilter: '',
  },
}

// Add-on pack presets targeting the Android main build; "Pack" succeeds and the remaining three test refusal cases.
const PACK_MAIN_PRESET = 'typescript/pack/main_preset="Android"\n'
export const PACKS: Readonly<Record<string, MainBuildPack>> = {
  Pack: { scene: 'res://pack/thing.tscn', excludeFilter: '', packOptions: PACK_MAIN_PRESET },
  'Pack missing import': {
    scene: 'res://pack/imports-missing.tscn',
    excludeFilter: '',
    packOptions: PACK_MAIN_PRESET,
  },
  'Pack excluding a module': {
    scene: 'res://pack/thing.tscn',
    excludeFilter: 'pack/sibling.ts',
    packOptions: PACK_MAIN_PRESET,
  },
  'Pack naming its main build twice': {
    scene: 'res://pack/thing.tscn',
    excludeFilter: '',
    packOptions: `${PACK_MAIN_PRESET}typescript/pack/main_fingerprints="test.typescript-fingerprints.json"\n`,
  },
}

const WEB_PACKS: Readonly<Record<string, MainBuildPack>> = {
  'Web pack': {
    scene: 'res://pack/thing.tscn',
    excludeFilter: '',
    packOptions: 'typescript/pack/main_preset="Web"\n',
  },
}

// Variants of the Web preset that the web export plugin must refuse.
const REFUSED_WEB_PRESETS: Readonly<Record<string, { excludeFilter: string; options: string }>> = {
  'Web, Thread Support on': {
    excludeFilter: EXCLUDE_FILTERS.web,
    options: WEB_OPTIONS.replace('variant/thread_support=false', 'variant/thread_support=true'),
  },
  'Web, Extensions Support off': {
    excludeFilter: EXCLUDE_FILTERS.web,
    options: WEB_OPTIONS.replace(
      'variant/extensions_support=true',
      'variant/extensions_support=false',
    ),
  },
  'Web, extension excluded': {
    excludeFilter: `${EXCLUDE_FILTERS.web}, addons/typescript/typescript.gdextension`,
    options: WEB_OPTIONS,
  },
}

const OPTIONS: Readonly<Record<Target, string>> = {
  android: ANDROID_OPTIONS,
  macos: MACOS_OPTIONS,
  linux: LINUX_OPTIONS,
  web: WEB_OPTIONS,
}

/** Returns the host editor's GDExtension library path in build/addon/bin/ (needed so headless exports load the extension). */
export function hostLibrary(platform: string): string {
  const library = HOST_LIBRARIES.get(platform)
  if (library === undefined) {
    throw new ToolFailure(
      `export-presets: no TypeScript library for ${platform}: the test project exports on macOS or Linux`,
    )
  }
  return join(ADDON, 'bin', library)
}

type AllResourcesPreset = {
  index: number
  name: string
  target: Target
  runnable: boolean
  excludeFilter: string
  options: string
}

function allResourcesPreset(preset: AllResourcesPreset): string {
  return `[preset.${preset.index}]

name="${preset.name}"
platform="${PRESET_NAMES[preset.target]}"
runnable=${preset.runnable ? 'true' : 'false'}
advanced_options=false
dedicated_server=false
custom_features=""
export_filter="all_resources"
include_filter=""
exclude_filter="${preset.excludeFilter}"
export_path=""
patches=PackedStringArray()
encryption_include_filters=""
encryption_exclude_filters=""
seed=0
encrypt_pck=false
encrypt_directory=false

[preset.${preset.index}.options]

${preset.options}`
}

function scenePackPreset(index: number, name: string): string {
  const target: Target = Object.hasOwn(WEB_PACKS, name) ? 'web' : 'android'
  const mainBuildPack = WEB_PACKS[name] ?? PACKS[name]
  const pack = mainBuildPack ?? SCENE_PACKS[name]
  if (pack === undefined) throw new Error(`export-presets: no pack ${name}`)
  return `[preset.${index}]

name="${name}"
platform="${PRESET_NAMES[target]}"
runnable=false
advanced_options=false
dedicated_server=false
custom_features=""
export_filter="resources"
export_files=PackedStringArray("${pack.scene}")
include_filter=""
exclude_filter="${pack.excludeFilter}"
export_path=""
patches=PackedStringArray()
encryption_include_filters=""
encryption_exclude_filters=""
seed=0
encrypt_pck=false
encrypt_directory=false

[preset.${index}.options]

${OPTIONS[target]}${mainBuildPack?.packOptions ?? ''}`
}

export function exportPresets(): string {
  const targets = TARGETS.map((target, index) =>
    allResourcesPreset({
      index,
      name: PRESET_NAMES[target],
      target,
      runnable: true,
      excludeFilter: EXCLUDE_FILTERS[target],
      options: OPTIONS[target],
    }),
  )
  const packNames = [...Object.keys(SCENE_PACKS), ...Object.keys(PACKS), ...Object.keys(WEB_PACKS)]
  const packs = packNames.map((name, index) => scenePackPreset(TARGETS.length + index, name))
  const refused = Object.entries(REFUSED_WEB_PRESETS).map(([name, preset], index) =>
    allResourcesPreset({
      index: TARGETS.length + packNames.length + index,
      name,
      target: 'web',
      runnable: false,
      ...preset,
    }),
  )
  return [...targets, ...packs, ...refused].join('\n')
}

/** Writes export_presets.cfg only when contents change, preserving mtime when up to date. */
export async function writeExportPresets(project = PROJECT): Promise<void> {
  const presetsFile = join(project, PRESETS_FILE)
  const presets = exportPresets()
  let written: string | null = null
  try {
    written = await readFile(presetsFile, 'utf8')
  } catch {}
  if (written !== presets) await writeFile(presetsFile, presets)
}
