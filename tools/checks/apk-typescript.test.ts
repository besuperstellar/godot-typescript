import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeReproducibleZip } from '@besuperstellar/stellar-build/archives'
import { readNativeLibrary } from '@besuperstellar/stellar-build/native-library'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  APK_ROOT,
  DECLARATIONS,
  EXTENSION_LIST,
  FINGERPRINTS,
  fingerprintedModules,
  LIBRARY,
  libraryProblems,
  moduleProblems,
  summary,
} from './apk-typescript.ts'

const MARKED = '{"format":"godot-typescript-declarations/1","stripped_at_export":true}'
const UNMARKED = '{"format":"godot-typescript-declarations/1"}'
const LISTING =
  'res://addons/other/other.gdextension\nres://addons/typescript/typescript.gdextension\n'
const ROOT = APK_ROOT
const APK_DECLARATIONS = ROOT + DECLARATIONS
const COMMAND = join(import.meta.dirname, 'apk-typescript-command.ts')

function shipped(...modules: string[]): string[] {
  return modules.flatMap(module => [ROOT + module, ROOT + FINGERPRINTS + module])
}

// Builds a minimal 64-bit little-endian aarch64 ELF with one PT_LOAD per alignment plus a
// 4-byte-aligned PT_NOTE (to verify non-PT_LOAD headers are ignored).
function elfWithLoadAlignments(...alignments: number[]): Uint8Array {
  const PROGRAM_HEADER_SIZE = 56
  const headers = [
    ...alignments.map(alignment => ({ kind: 1, alignment })),
    { kind: 4, alignment: 4 },
  ]
  const bytes = new Uint8Array(64 + headers.length * PROGRAM_HEADER_SIZE)
  const view = new DataView(bytes.buffer)
  bytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1])
  view.setUint16(16, 3, true)
  view.setUint16(18, 183, true)
  view.setUint32(20, 1, true)
  view.setBigUint64(32, 64n, true)
  view.setUint16(52, 64, true)
  view.setUint16(54, PROGRAM_HEADER_SIZE, true)
  view.setUint16(56, headers.length, true)
  headers.forEach(({ kind, alignment }, index) => {
    const offset = 64 + index * PROGRAM_HEADER_SIZE
    view.setUint32(offset, kind, true)
    view.setBigUint64(offset + 48, BigInt(alignment), true)
  })
  return bytes
}

function libraryWithLoadAlignments(...alignments: number[]) {
  return readNativeLibrary(elfWithLoadAlignments(...alignments))
}

describe('moduleProblems', () => {
  it('passes a matching APK', () => {
    const names = new Set([
      LIBRARY,
      EXTENSION_LIST,
      APK_DECLARATIONS,
      ...shipped('src/player-ship.ts', 'src/enemy.ts'),
    ])
    expect(fingerprintedModules(names, ROOT)).toEqual(['src/enemy.ts', 'src/player-ship.ts'])
    expect(moduleProblems(names, MARKED, ROOT)).toEqual([])
    expect(summary(2, [])).toBe(
      'TypeScript: library present, extension listed, 2/2 modules, declarations present',
    )
  })

  it('reads a pack, which has its files at its root', () => {
    const names = new Set([DECLARATIONS, 'src/enemy.ts', `${FINGERPRINTS}src/enemy.ts`])
    expect(fingerprintedModules(names, '')).toEqual(['src/enemy.ts'])
    expect(moduleProblems(names, MARKED, '')).toEqual([])
  })

  it('fails a fingerprinted module missing, naming it', () => {
    const names = new Set([
      APK_DECLARATIONS,
      ...shipped('src/enemy.ts', 'src/player-ship.ts').filter(
        name => name !== `${ROOT}src/player-ship.ts`,
      ),
    ])
    expect(moduleProblems(names, MARKED, ROOT)).toEqual([
      "no assets/src/player-ship.ts: the export fingerprinted it, but doesn't hold it",
    ])
  })

  it('fails a .ts with no fingerprint file, naming it', () => {
    const names = new Set([
      APK_DECLARATIONS,
      ...shipped('src/enemy.ts'),
      `${ROOT}src/excluded/node-only.test.ts`,
      `${ROOT}src/types.d.ts`,
    ])
    const problems = moduleProblems(names, MARKED, ROOT)
    expect(problems).toHaveLength(2)
    expect(problems[0]).toContain(
      'assets/src/excluded/node-only.test.ts has no fingerprint file ' +
        '(assets/.godot/typescript/fingerprints/src/excluded/node-only.test.ts)',
    )
    expect(problems[1]).toContain('assets/src/types.d.ts has no fingerprint file')
    expect(problems[1]).toContain("TypeScript it didn't ship as a module")
  })

  it('fails no declarations file, naming the extension', () => {
    const names = new Set([LIBRARY, EXTENSION_LIST])
    expect(libraryProblems(names, LISTING, libraryWithLoadAlignments(16384))).toEqual([])
    const problems = moduleProblems(names, '', ROOT)
    expect(problems).toEqual([
      'no declarations file (assets/.godot/typescript/declarations.json): the exporting ' +
        'editor did not load the TypeScript extension, so it left every module out',
    ])
    expect(summary(0, problems).match(/FAIL:/g)).toHaveLength(1)
  })

  it('names the extension only for a missing declarations file', () => {
    const names = new Set([
      APK_DECLARATIONS,
      ...shipped('src/enemy.ts').filter(name => name !== `${ROOT}src/enemy.ts`),
      `${ROOT}src/stray.ts`,
    ])
    const problems = moduleProblems(names, UNMARKED, ROOT)
    expect(problems).toHaveLength(3)
    expect(problems.filter(problem => problem.includes('did not load'))).toEqual([])
  })

  it.each([UNMARKED, '{"stripped_at_export":"true"}', 'not JSON'])(
    'fails a declarations file without the stripped mark, naming it: %s',
    declarations => {
      const names = new Set([APK_DECLARATIONS, ...shipped('src/player-ship.ts')])
      const problems = moduleProblems(names, declarations, ROOT)
      expect(problems).toHaveLength(1)
      expect(problems[0]).toContain('is not marked stripped_at_export')
    },
  )

  it('fails a .ts remap or amaro in the APK', () => {
    const names = new Set([
      APK_DECLARATIONS,
      ...shipped('src/player-ship.ts'),
      'assets/src/player-ship.ts.remap',
      'assets/main.tscn.remap',
      'assets/addons/typescript/amaro/amaro.wasm',
    ])
    const problems = moduleProblems(names, MARKED, ROOT)
    expect(problems).toHaveLength(2)
    expect(problems[0]).toContain('assets/addons/typescript/amaro/amaro.wasm')
    expect(problems[0]).toContain('type stripper')
    expect(problems[1]).toContain('assets/src/player-ship.ts.remap:')
    expect(problems[1]).toContain('under its own path')
  })
})

describe('libraryProblems', () => {
  it('passes a listed, aligned library', () => {
    const names = new Set([LIBRARY, EXTENSION_LIST])
    expect(libraryProblems(names, LISTING, libraryWithLoadAlignments(16384))).toEqual([])
  })

  it('fails no library, naming it', () => {
    const problems = libraryProblems(new Set([EXTENSION_LIST]), LISTING, null)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(`no ${LIBRARY}`)
  })

  it('fails a misaligned library', () => {
    const problems = libraryProblems(
      new Set([LIBRARY]),
      LISTING,
      libraryWithLoadAlignments(16384, 4096),
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('aligned to 4096 bytes, not 16 KB')
  })

  it('fails the extension unlisted', () => {
    const problems = libraryProblems(
      new Set([LIBRARY]),
      'res://addons/not_typescript.gdextension\n',
      libraryWithLoadAlignments(16384),
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('names no typescript.gdextension')
  })

  it("fails a library that is not an ELF library, with the reader's reason", () => {
    const names = new Set([LIBRARY])
    const unreadable = readNativeLibrary(new TextEncoder().encode('not a library'))
    expect(libraryProblems(names, LISTING, unreadable)).toEqual([
      `${LIBRARY} is not a library Android loads: malformed: Could not read file magic`,
    ])
    expect(libraryProblems(names, LISTING, { format: 'mach-o', architectures: [] })).toEqual([
      `${LIBRARY} is not a library Android loads: a Mach-O file`,
    ])
  })
})

describe('the 16 KB alignment', () => {
  it('reads only the LOAD segments', () => {
    expect(libraryWithLoadAlignments(16384, 65536)).toMatchObject({
      format: 'elf',
      loadAlignments: [16384, 65536],
    })
  })

  it('passes a 16 KB aligned library', () => {
    const names = new Set([LIBRARY])
    expect(libraryProblems(names, LISTING, libraryWithLoadAlignments(16384, 16384))).toEqual([])
  })

  it('fails a 4 KB aligned library', () => {
    const problems = libraryProblems(
      new Set([LIBRARY]),
      LISTING,
      libraryWithLoadAlignments(16384, 4096),
    )
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('aligned to 4096 bytes, not 16 KB')
  })
})

describe('apk-typescript-command.ts', () => {
  let folder: string

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'apk-typescript-'))
  })

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true })
  })

  async function writeApk(entries: Record<string, string | Uint8Array>): Promise<string> {
    const inputs = await Promise.all(
      Object.entries(entries).map(async ([nameInZip, content], index) => {
        const sourcePath = join(folder, `entry-${index}`)
        await writeFile(sourcePath, content)
        return { nameInZip, sourcePath, executable: false }
      }),
    )
    const apk = join(folder, 'game.apk')
    await writeReproducibleZip(inputs, apk)
    return apk
  }

  function runCheck(...args: string[]): { status: number | null; output: string } {
    const run = spawnSync(process.execPath, [COMMAND, ...args], { encoding: 'utf8' })
    return { status: run.status, output: run.stdout + run.stderr }
  }

  it('takes an APK as its only input', async () => {
    const apk = await writeApk({
      [LIBRARY]: elfWithLoadAlignments(16384),
      [EXTENSION_LIST]: LISTING,
      [APK_DECLARATIONS]: MARKED,
      ...Object.fromEntries(shipped('src/enemy.ts').map(name => [name, ''])),
    })
    expect(runCheck(apk)).toEqual({
      status: 0,
      output: 'TypeScript: library present, extension listed, 1/1 modules, declarations present\n',
    })
    expect(runCheck(apk, '--preset', 'Android').status).toBe(2)
    expect(runCheck(apk, 'another.apk').status).toBe(2)
    expect(runCheck().status).toBe(2)
    expect(runCheck(join(folder, 'missing.apk')).status).toBe(2)
    const notApk = join(folder, 'not.apk')
    await writeFile(notApk, 'not a zip')
    expect(runCheck(notApk).status).toBe(2)
  })

  it('exits 1 with a FAIL line per problem', async () => {
    const apk = await writeApk({
      [LIBRARY]: elfWithLoadAlignments(4096),
      [EXTENSION_LIST]: LISTING,
    })
    const { status, output } = runCheck(apk)
    expect(status).toBe(1)
    expect(output.trimEnd().split('\n')).toEqual([
      expect.stringMatching(/^FAIL: TypeScript: .* aligned to 4096 bytes, not 16 KB/),
      expect.stringMatching(/^FAIL: TypeScript: no declarations file/),
    ])
  })

  it('prints its usage and exits 0 for --help', () => {
    const { status, output } = runCheck('--help')
    expect(status).toBe(0)
    expect(output).toMatch(/^usage: apk-typescript-command\.ts \[-h\] apk\n/)
  })
})
