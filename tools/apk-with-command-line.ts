// Godot on Android reads command-line arguments from assets/_cl_ inside the APK: a little-endian
// uint32 count followed by (uint32 byte length, UTF-8 bytes) per argument. `am start` cannot pass
// arguments because Godot's launcher alias drops intent extras and GodotApp is not exported.
// Re-signing with the export's debug keystore lets `adb install -r` upgrade the app in place
// without wiping user:// data.
import { spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AndroidToolchain, DebugKeystore } from '@besuperstellar/stellar-build/android'
import {
  fileSource,
  readZipEntries,
  readZipEntryBytes,
} from '@besuperstellar/stellar-build/archives'
import { compareVersions } from '@besuperstellar/stellar-build/native-library'
import { environmentWithJavaFirst } from './android-environment.ts'
import { ToolFailure } from './tool-failure.ts'

export const COMMAND_LINE_ENTRY = 'assets/_cl_'
const USER_ARGUMENTS_SEPARATOR = '--'
const SIGNATURE_FOLDER = 'META-INF/'

export type ApkCommandLineRewrite = {
  apk: string
  out: string
  /** Deduped arguments placed before `--`. */
  engineArguments: readonly string[]
  /** Arguments placed after `--`, or null to preserve existing user arguments. */
  userArguments: readonly string[] | null
  toolchain: AndroidToolchain
  keystore: DebugKeystore
  env: NodeJS.ProcessEnv
}

export function commandLineFromCl(data: Uint8Array): string[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const count = view.getUint32(0, true)
  const args: string[] = []
  let offset = 4
  for (let index = 0; index < count; index++) {
    const length = view.getUint32(offset, true)
    const end = offset + 4 + length
    if (end > data.byteLength)
      throw new RangeError(`${COMMAND_LINE_ENTRY} ends inside argument ${index}`)
    args.push(decoder.decode(data.subarray(offset + 4, end)))
    offset = end
  }
  return args
}

export function clFromCommandLine(args: readonly string[]): Uint8Array {
  const encoded = args.map(argument => new TextEncoder().encode(argument))
  const data = new Uint8Array(4 + encoded.reduce((total, bytes) => total + 4 + bytes.length, 0))
  const view = new DataView(data.buffer)
  view.setUint32(0, encoded.length, true)
  let offset = 4
  for (const bytes of encoded) {
    view.setUint32(offset, bytes.length, true)
    data.set(bytes, offset + 4)
    offset += 4 + bytes.length
  }
  return data
}

/**
 * Merges `engineArguments` (deduped) before `--` and replaces arguments after `--` when
 * `userArguments` is non-null. Omits `--` when no user arguments remain.
 */
export function commandLineWithEngineArguments(
  args: readonly string[],
  engineArguments: readonly string[],
  userArguments: readonly string[] | null = null,
): string[] {
  const separator = args.indexOf(USER_ARGUMENTS_SEPARATOR)
  const engine = separator === -1 ? [...args] : args.slice(0, separator)
  const user = userArguments ?? (separator === -1 ? [] : args.slice(separator + 1))
  const command = [
    ...engine.filter(argument => !engineArguments.includes(argument)),
    ...engineArguments,
  ]
  return user.length > 0 ? [...command, USER_ARGUMENTS_SEPARATOR, ...user] : command
}

/** Returns the highest version in `versions` by numeric segments (so "36.0.0" beats "9.0.0"), or null when empty. */
export function newestVersion(versions: readonly string[]): string | null {
  return [...versions].sort(compareVersions).at(-1) ?? null
}

export async function findBuildTool(androidHome: string, name: string): Promise<string> {
  const folder = join(androidHome, 'build-tools')
  const versions: string[] = []
  for (const version of await readdir(folder).catch(() => [])) {
    if (
      await stat(join(folder, version, name)).then(
        () => true,
        () => false,
      )
    )
      versions.push(version)
  }
  const newest = newestVersion(versions)
  if (newest === null) throw new ToolFailure(`apk-with-command-line: no ${name} under ${folder}`)
  return join(folder, newest, name)
}

function runTool(
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'inherit', 'inherit'] })
    child.on('error', error =>
      reject(new ToolFailure(`apk-with-command-line: can't run ${command}: ${error.message}`)),
    )
    child.on('exit', code => {
      if (code === 0) resolve()
      else
        reject(
          new ToolFailure(`apk-with-command-line: ${command} ${args.join(' ')} exited ${code}`),
        )
    })
  })
}

/**
 * Copies `rewrite.apk` to `rewrite.out` with updated `assets/_cl_`, 16 KB zipalign, and a fresh
 * v2/v3 signature, returning the resulting argument list. Uses the system `zip` to update `_cl_` in
 * place because stellar-build's zip writer deflates every entry, whereas Android requires
 * uncompressed APK entries to stay stored.
 */
export async function writeApkWithCommandLine(rewrite: ApkCommandLineRewrite): Promise<string[]> {
  const { keystore, toolchain } = rewrite
  if (
    !(await stat(keystore.path).then(
      () => true,
      () => false,
    ))
  ) {
    throw new ToolFailure(
      `apk-with-command-line: no debug keystore at ${keystore.path} (Android Studio, or keytool -genkey, creates it)`,
    )
  }
  const source = await fileSource(rewrite.apk)
  const entries = await readZipEntries(source)
  const commandLineEntry = entries.find(entry => entry.name === COMMAND_LINE_ENTRY)
  const existing =
    commandLineEntry === undefined
      ? []
      : commandLineFromCl(await readZipEntryBytes(source, commandLineEntry))
  const args = commandLineWithEngineArguments(
    existing,
    rewrite.engineArguments,
    rewrite.userArguments,
  )
  const removed = entries
    .map(entry => entry.name)
    .filter(name => name.startsWith(SIGNATURE_FOLDER) || name === COMMAND_LINE_ENTRY)
  const folder = await mkdtemp(join(tmpdir(), 'apk-with-command-line-'))
  try {
    const unaligned = join(folder, 'unaligned.apk')
    await copyFile(rewrite.apk, unaligned)
    // -nw disables zip wildcard matching in entry names.
    if (removed.length > 0) await runTool('zip', ['-q', '-nw', '-d', unaligned, ...removed])
    const files = join(folder, 'files')
    await mkdir(join(files, 'assets'), { recursive: true })
    await writeFile(join(files, COMMAND_LINE_ENTRY), clFromCommandLine(args))
    await runTool('zip', ['-q', '-0', '-X', unaligned, COMMAND_LINE_ENTRY], { cwd: files })
    const aligned = join(folder, 'aligned.apk')
    await runTool(await findBuildTool(toolchain.androidHome, 'zipalign'), [
      '-f',
      '-P',
      '16',
      '4',
      unaligned,
      aligned,
    ])
    await runTool(
      await findBuildTool(toolchain.androidHome, 'apksigner'),
      [
        'sign',
        '--ks',
        keystore.path,
        '--ks-key-alias',
        keystore.alias,
        '--ks-pass',
        `pass:${keystore.password}`,
        '--out',
        rewrite.out,
        aligned,
      ],
      { env: environmentWithJavaFirst(rewrite.env, toolchain) },
    )
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
  return args
}
