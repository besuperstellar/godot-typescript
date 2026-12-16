// CLI entrypoint bundled into addons/typescript/checks/apk-typescript.mjs:
//   node addons/typescript/checks/apk-typescript.mjs <apk>
// Games rely on its arguments, output format, and exit codes: 0 on pass, 1 on check failures, 2 on
// bad arguments or an unreadable APK (docs/contributing.md, "What games rely on").
// Separate from apk-typescript.ts because import.meta.main is undefined before Node 24.2.
import { basename } from 'node:path'
import { parseArgs } from 'node:util'
import {
  fileSource,
  readZipEntries,
  readZipEntryBytes,
} from '@besuperstellar/stellar-build/archives'
import { type NativeLibrary, readNativeLibrary } from '@besuperstellar/stellar-build/native-library'
import {
  APK_ROOT,
  DECLARATIONS,
  EXTENSION_LIST,
  fingerprintedModules,
  LIBRARY,
  libraryProblems,
  moduleProblems,
  summary,
} from './apk-typescript.ts'

type CommandLine =
  { kind: 'help' } | { kind: 'check'; apk: string } | { kind: 'wrong'; problem: string }

type ApkContents = {
  names: Set<string>
  extensionList: string
  library: NativeLibrary | { problem: string } | null
  declarations: string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readCommandLine(argv: string[]): CommandLine {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      options: { help: { type: 'boolean', short: 'h' } },
      allowPositionals: true,
      strict: true,
    })
    const [apk, ...extra] = positionals
    if (values.help === true) return { kind: 'help' }
    if (apk === undefined)
      return { kind: 'wrong', problem: 'the following arguments are required: apk' }
    if (extra.length > 0)
      return { kind: 'wrong', problem: `unrecognized arguments: ${extra.join(' ')}` }
    return { kind: 'check', apk }
  } catch (error) {
    return { kind: 'wrong', problem: errorMessage(error) }
  }
}

async function readApk(path: string): Promise<ApkContents> {
  const source = await fileSource(path)
  const entries = new Map((await readZipEntries(source)).map(entry => [entry.name, entry]))
  const readBytes = async (name: string): Promise<Uint8Array | null> => {
    const entry = entries.get(name)
    return entry === undefined ? null : readZipEntryBytes(source, entry)
  }
  const readText = async (name: string): Promise<string> => {
    const bytes = await readBytes(name)
    return bytes === null ? '' : new TextDecoder().decode(bytes)
  }
  const library = await readBytes(LIBRARY)
  return {
    names: new Set(entries.keys()),
    extensionList: await readText(EXTENSION_LIST),
    library: library === null ? null : readNativeLibrary(library),
    declarations: await readText(APK_ROOT + DECLARATIONS),
  }
}

async function checkApk(argv: string[]): Promise<number> {
  const name = basename(process.argv[1] ?? 'apk-typescript-command.ts')
  const usage = `usage: ${name} [-h] apk`
  const commandLine = readCommandLine(argv)
  switch (commandLine.kind) {
    case 'help':
      console.log(
        `${usage}\n\nChecks that a Godot Android APK contains the TypeScript extension and its scripts.`,
      )
      return 0
    case 'wrong':
      console.error(`${usage}\n${name}: error: ${commandLine.problem}`)
      return 2
    case 'check':
      break
  }
  let contents: ApkContents
  try {
    contents = await readApk(commandLine.apk)
  } catch (error) {
    console.error(`${name}: can't read ${commandLine.apk}: ${errorMessage(error)}`)
    return 2
  }
  const problems = [
    ...libraryProblems(contents.names, contents.extensionList, contents.library),
    ...moduleProblems(contents.names, contents.declarations, APK_ROOT),
  ]
  console.log(summary(fingerprintedModules(contents.names, APK_ROOT).length, problems))
  return problems.length === 0 ? 0 : 1
}

process.exitCode = await checkApk(process.argv.slice(2))
