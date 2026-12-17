import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, posix } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ToolFailure } from '../../tools/tool-failure.ts'
import {
  EXCLUDE_FILTERS,
  exportPresets,
  hostLibrary,
  PACKS,
  PRESET_NAMES,
  PRESETS_FILE,
  PROJECT,
  writeExportPresets,
} from './export-presets.ts'

const COMMAND = join(import.meta.dirname, 'export-presets-command.ts')

function presetSection(name: string): string {
  const section = exportPresets()
    .split(/(?=^\[preset\.\d+\]$)/m)
    .find(part => part.includes(`name="${name}"`))
  if (section === undefined) throw new Error(`no preset ${name}`)
  return section
}

function excludeFilter(name: string): string {
  return /^exclude_filter="([^"]*)"$/m.exec(presetSection(name))?.[1] ?? ''
}

describe('exportPresets', () => {
  it('is the committed file', async () => {
    const rewrite = 'node test/export/export-presets-command.ts write'
    let committed: string | null = null
    try {
      committed = await readFile(join(PROJECT, PRESETS_FILE), 'utf8')
    } catch {}
    expect(committed, `test/export_presets.cfg is missing: ${rewrite} writes it`).not.toBeNull()
    expect(
      committed,
      `test/export_presets.cfg differs from exportPresets(): ${rewrite} rewrites it`,
    ).toBe(exportPresets())
  })

  it('holds every preset, in order', () => {
    const presets = exportPresets()
    expect([...presets.matchAll(/^name="([^"]+)"$/gm)].map(match => match[1])).toEqual([
      'Android',
      'macOS',
      'Linux',
      'Web',
      'Selected scene',
      'Missing import',
      'Pack',
      'Pack missing import',
      'Pack excluding a module',
      'Pack naming its main build twice',
      'Web pack',
      'Web, Thread Support on',
      'Web, Extensions Support off',
      'Web, extension excluded',
    ])
    expect([...presets.matchAll(/^\[preset\.(\d+)\]$/gm)].map(match => match[1])).toEqual(
      Array.from({ length: 14 }, (_, index) => String(index)),
    )
  })

  it('leaves the pack and the editor plugin out of every target, and names the Android main build in each pack', () => {
    for (const name of Object.values(PRESET_NAMES)) {
      expect(excludeFilter(name)).toContain('pack/*')
      expect(excludeFilter(name)).toContain('addons/ts_plugin/*')
    }
    for (const name of Object.keys(PACKS)) {
      expect(presetSection(name)).toContain('typescript/pack/main_preset="Android"')
    }
    expect(presetSection('Pack')).toContain(
      'export_files=PackedStringArray("res://pack/thing.tscn")',
    )
    expect(presetSection('Android')).not.toContain('typescript/pack/')
    expect(presetSection('Pack naming its main build twice')).toContain(
      'typescript/pack/main_fingerprints=',
    )
  })

  it('makes each refused web preset the Web preset with one change', () => {
    const webFilter = EXCLUDE_FILTERS.web
    const changes: Record<string, [string, string]> = {
      'Web, Thread Support on': ['variant/thread_support=false', 'variant/thread_support=true'],
      'Web, Extensions Support off': [
        'variant/extensions_support=true',
        'variant/extensions_support=false',
      ],
      'Web, extension excluded': [
        `exclude_filter="${webFilter}"`,
        `exclude_filter="${webFilter}, addons/typescript/typescript.gdextension"`,
      ],
    }
    // Ignore section headers, name, and runnable so each diff checks only the single intended option change.
    const identity = /^(\[preset\.\d+(\.options)?\]|name=.*|runnable=.*)$/
    const kept = (name: string) =>
      presetSection(name)
        .replace(/\n+$/, '')
        .split('\n')
        .filter(line => !identity.test(line))
    const web = kept('Web')
    for (const [name, change] of Object.entries(changes)) {
      expect(presetSection(name)).toContain('runnable=false')
      const refused = kept(name)
      expect(refused, name).toHaveLength(web.length)
      const differing = web.flatMap((line, index) =>
        line === refused[index] ? [] : [[line, refused[index]]],
      )
      expect(differing, name).toEqual([change])
    }
  })

  it('makes the web pack a Web preset of the pack naming the Web main build', () => {
    const preset = presetSection('Web pack')
    expect(preset).toContain('platform="Web"')
    expect(preset).toContain('export_files=PackedStringArray("res://pack/thing.tscn")')
    expect(preset).toContain('typescript/pack/main_preset="Web"')
    expect(preset).toContain('variant/extensions_support=true')
  })

  it('makes a scene pack export its scene and what it needs', () => {
    const preset = presetSection('Selected scene')
    expect(preset).toContain('export_filter="resources"')
    expect(preset).toContain(
      'export_files=PackedStringArray("res://src/dependencies/lists-its-imports.tscn")',
    )
    expect(preset).toContain('exclude_filter="src/dependencies/by-path.ts"')
    expect(preset).toContain('runnable=false')
  })

  it('makes Android arm64 only, without Gradle', () => {
    const preset = presetSection('Android')
    expect(preset).toContain('platform="Android"')
    expect(preset).toContain('architectures/arm64-v8a=true')
    for (const other of ['armeabi-v7a', 'x86', 'x86_64']) {
      expect(preset).toContain(`architectures/${other}=false`)
    }
    expect(preset).toContain('gradle_build/use_gradle_build=false')
  })

  it("gives Android its own package and the inspector's permission", () => {
    const preset = presetSection('Android')
    expect(preset).toContain('package/unique_name="com.adaptivelearninglabs.typescript.test"')
    expect(preset).toContain('permissions/internet=true')
  })

  it('makes macOS universal, loading the library and compiling code', () => {
    const preset = presetSection('macOS')
    expect(preset).toContain('binary_format/architecture="universal"')
    expect(preset).toContain('codesign/entitlements/allow_jit_code_execution=true')
    expect(preset).toContain('codesign/entitlements/disable_library_validation=true')
    expect(preset).toContain(
      'application/bundle_identifier="com.adaptivelearninglabs.typescript.test"',
    )
  })

  it('makes Linux x86_64 with its pack beside it', () => {
    const preset = presetSection('Linux')
    expect(preset).toContain('binary_format/architecture="x86_64"')
    expect(preset).toContain('binary_format/embed_pck=false')
  })

  it('gives the web extensions and no threads', () => {
    const preset = presetSection('Web')
    expect(preset).toContain('variant/extensions_support=true')
    expect(preset).toContain('variant/thread_support=false')
  })

  it("leaves the other targets' libraries out of every preset", () => {
    const libraries: Record<string, string> = {
      Android: 'x.android.arm64.so',
      macOS: 'x.macos.arm64.dylib',
      Linux: 'x.linux.x64.so',
      Web: 'x.web.wasm32.wasm',
    }
    for (const name of Object.keys(libraries)) {
      const patterns = excludeFilter(name)
        .split(',')
        .map(pattern => pattern.trim())
      for (const [other, library] of Object.entries(libraries)) {
        const excluded = patterns.some(pattern =>
          posix.matchesGlob(`addons/typescript/bin/${library}`, pattern),
        )
        expect(excluded, `${name} preset and the ${other} library`).toBe(other !== name)
      }
    }
  })
})

describe('hostLibrary', () => {
  it("is this system's", () => {
    expect(basename(hostLibrary('darwin'))).toBe('libtypescript.macos.arm64.dylib')
    expect(basename(hostLibrary('linux'))).toBe('libtypescript.linux.x64.so')
    expect(() => hostLibrary('win32')).toThrow(ToolFailure)
    expect(() => hostLibrary('win32')).toThrow('win32')
  })
})

describe('writeExportPresets', () => {
  let project = ''
  beforeEach(async () => {
    project = await mkdtemp(join(tmpdir(), 'export-presets-'))
  })
  afterEach(async () => {
    await rm(project, { recursive: true, force: true })
  })

  it('leaves an equal file untouched', async () => {
    const presetsFile = join(project, 'export_presets.cfg')
    await writeExportPresets(project)
    expect(await readFile(presetsFile, 'utf8')).toBe(exportPresets())
    await utimes(presetsFile, 1_000_000, 1_000_000)
    await writeExportPresets(project)
    expect((await stat(presetsFile)).mtimeMs).toBe(1_000_000_000)
    await writeFile(presetsFile, '[preset.0]\n')
    await writeExportPresets(project)
    expect(await readFile(presetsFile, 'utf8')).toBe(exportPresets())
  })

  it('is written by the command, which exits 2 on other arguments', () => {
    expect(spawnSync(process.execPath, [COMMAND, 'read']).status).toBe(2)
    expect(spawnSync(process.execPath, [COMMAND]).status).toBe(2)
  })
})
