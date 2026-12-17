// Checks that a Godot Android APK contains the TypeScript extension and its stripped scripts.
//
// During export, the TypeScript plugin writes a fingerprint file at
// .godot/typescript/fingerprints/<path> for each module it includes, so the APK itself records
// which modules must be present without reading a project folder or export preset. The check reads
// only zip entries and ELF headers, never the binary manifest, so it runs without Android SDK tools
// such as aapt2.
//
// An editor that fails to load the extension still exits 0 and copies the native library, while
// dropping declarations.json (added by src/v8/export_plugin.cpp) and every module. Without
// "stripped_at_export": true, the runtime tries to strip types at load time and fails because
// exports omit amaro/. Google Play requires 16 KB page alignment; a 4 KB-aligned library fails to
// load on 16 KB devices.
//
// Limitation: in a selected-scenes preset, a module reached only through dynamic import() is
// invisible to the export plugin and goes unchecked if Godot omits it.
import type { NativeLibrary } from '@besuperstellar/stellar-build/native-library'
import { z } from 'zod'

// APKs store res:// files under assets/, whereas .pck and .zip exports store them at the archive root.
export const APK_ROOT = 'assets/'
export const LIBRARY = 'lib/arm64-v8a/libtypescript.android.arm64.so'
export const EXTENSION_LIST = `${APK_ROOT}.godot/extension_list.cfg`
// Paths relative to the archive's res:// root.
export const DECLARATIONS = '.godot/typescript/declarations.json'
export const FINGERPRINTS = '.godot/typescript/fingerprints/'
const PROJECT_DATA = '.godot/'
const PAGE_SIZE = 16384

const StrippedDeclarationsSchema = z.object({ stripped_at_export: z.literal(true) })

/** Returns sorted paths (relative to res://) for every module fingerprinted under `root` in `names`. */
export function fingerprintedModules(names: ReadonlySet<string>, root: string): string[] {
  const prefix = root + FINGERPRINTS
  return [...names]
    .filter(name => name.startsWith(prefix) && !name.endsWith('/'))
    .map(name => name.slice(prefix.length))
    .sort()
}

function isStrippedAtExport(declarations: string): boolean {
  let parsed: unknown
  try {
    parsed = JSON.parse(declarations)
  } catch {
    return false
  }
  return StrippedDeclarationsSchema.safeParse(parsed).success
}

/**
 * Checks exported TypeScript modules and declarations in an archive.
 * `names` holds archive entry paths, `root` prefixes res:// files ("assets/" in an APK, "" in a
 * .zip), and `declarations` is declarations.json's text (or "" when missing).
 */
export function moduleProblems(
  names: ReadonlySet<string>,
  declarations: string,
  root: string,
): string[] {
  const problems: string[] = []
  if (!names.has(root + DECLARATIONS)) {
    problems.push(
      `no declarations file (${root}${DECLARATIONS}): the exporting editor did not load the ` +
        'TypeScript extension, so it left every module out',
    )
  } else if (!isStrippedAtExport(declarations)) {
    problems.push(
      `${root}${DECLARATIONS} is not marked stripped_at_export: the exporting editor did not strip ` +
        'the modules',
    )
  }
  const modules = fingerprintedModules(names, root)
  for (const module of modules) {
    if (!names.has(root + module)) {
      problems.push(`no ${root}${module}: the export fingerprinted it, but doesn't hold it`)
    }
  }
  const shipped = new Set(modules.map(module => root + module))
  for (const name of [...names].sort()) {
    if (
      name.startsWith(root) &&
      name.endsWith('.ts') &&
      !name.startsWith(root + PROJECT_DATA) &&
      !shipped.has(name)
    ) {
      problems.push(
        `${name} has no fingerprint file (${root}${FINGERPRINTS}${name.slice(root.length)}): the ` +
          "export holds TypeScript it didn't ship as a module",
      )
    } else if (name.endsWith('.ts.remap')) {
      problems.push(
        `${name}: a .ts remap reached the export, which ships each .ts stripped under its own path`,
      )
    } else if (name.split('/').slice(0, -1).includes('amaro')) {
      problems.push(
        `${name}: the type stripper reached the export (addons/typescript/amaro/.gdignore keeps it out)`,
      )
    }
  }
  return problems
}

function alignmentProblems(library: NativeLibrary | { problem: string }): string[] {
  if ('problem' in library) return [`${LIBRARY} is not a library Android loads: ${library.problem}`]
  if (library.format !== 'elf') return [`${LIBRARY} is not a library Android loads: a Mach-O file`]
  const small = [
    ...new Set(library.loadAlignments.filter(alignment => alignment < PAGE_SIZE)),
  ].sort((left, right) => left - right)
  if (small.length === 0) return []
  return [
    `${LIBRARY} has LOAD segments aligned to ${small.join(', ')} bytes, not 16 KB: it fails ` +
      'to load on a device with 16 KB pages (an extension release built without 16 KB pages)',
  ]
}

/**
 * Checks the APK's native library and GDExtension registration.
 * Pass `extensionList` as "" and `library` as null when those entries are absent from `names`.
 */
export function libraryProblems(
  names: ReadonlySet<string>,
  extensionList: string,
  library: NativeLibrary | { problem: string } | null,
): string[] {
  const problems: string[] = []
  if (!names.has(LIBRARY)) {
    problems.push(
      `no ${LIBRARY}: the TypeScript script language's library is not in the APK ` +
        "(addons/typescript/bin, from the extension's release; the preset's exclude_filter)",
    )
  } else if (library !== null) {
    problems.push(...alignmentProblems(library))
  }
  const listed = extensionList
    .split(/\r\n|\r|\n/)
    .some(line => line.trim().split('/').at(-1) === 'typescript.gdextension')
  if (!listed) {
    problems.push(
      `${EXTENSION_LIST} names no typescript.gdextension: the TypeScript script language ` +
        'will not load',
    )
  }
  return problems
}

export function summary(modules: number, problems: readonly string[]): string {
  if (problems.length === 0) {
    return `TypeScript: library present, extension listed, ${modules}/${modules} modules, declarations present`
  }
  return problems.map(problem => `FAIL: TypeScript: ${problem}`).join('\n')
}
