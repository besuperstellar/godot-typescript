import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  fileSource,
  readZipEntries,
  readZipEntryBytes,
  writeReproducibleZip,
} from '@besuperstellar/stellar-build/archives'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  COMMAND_LINE_ENTRY,
  clFromCommandLine,
  commandLineFromCl,
  commandLineWithEngineArguments,
  newestVersion,
  writeApkWithCommandLine,
} from './apk-with-command-line.ts'
import { ToolFailure } from './tool-failure.ts'

describe('the _cl_ command line', () => {
  it.each([
    [[]],
    [['--xr-mode', 'off', '--remote-debug', 'tcp://127.0.0.1:6007']],
    [['--title=Ünïcödé ☃']],
    [['res://suite.tscn', '--', '--inspect=0', '--mode=all']],
  ])('round-trips %j', args => {
    expect(commandLineFromCl(clFromCommandLine(args))).toEqual(args)
  })

  it('writes an empty command line as a zero count', () => {
    expect(clFromCommandLine([])).toEqual(new Uint8Array([0, 0, 0, 0]))
  })
})

describe('commandLineWithEngineArguments', () => {
  const remoteDebug = ['--remote-debug', 'tcp://127.0.0.1:6007']

  it('adds the engine arguments once, before the user arguments', () => {
    const once = commandLineWithEngineArguments(
      ['--xr-mode', 'off', '--', '--mode=all'],
      remoteDebug,
    )
    expect(once).toEqual(['--xr-mode', 'off', ...remoteDebug, '--', '--mode=all'])
    expect(commandLineWithEngineArguments(once, remoteDebug)).toEqual(once)
  })

  it('keeps the engine arguments when it replaces the user arguments', () => {
    expect(
      commandLineWithEngineArguments(
        ['--xr-mode', 'off', '--', '--old'],
        ['res://bench/bench.tscn'],
        ['--inspect=0'],
      ),
    ).toEqual(['--xr-mode', 'off', 'res://bench/bench.tscn', '--', '--inspect=0'])
  })

  it('leaves no separator when there are no user arguments', () => {
    expect(commandLineWithEngineArguments(['--xr-mode', 'off', '--', '--old'], [], [])).toEqual([
      '--xr-mode',
      'off',
    ])
  })
})

describe('newestVersion', () => {
  it('compares build tools by number, not as text', () => {
    expect(newestVersion(['9.0.0', '36.0.0', '35.0.1'])).toBe('36.0.0')
    expect(newestVersion([])).toBeNull()
  })
})

describe('writeApkWithCommandLine', () => {
  let folder = ''
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'apk-with-command-line-test-'))
  })
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true })
  })

  async function buildTool(sdk: string, version: string, name: string, body: string) {
    const tools = join(sdk, 'build-tools', version)
    await mkdir(tools, { recursive: true })
    await writeFile(join(tools, name), `#!/bin/sh\n${body}\n`)
    await chmod(join(tools, name), 0o755)
  }

  it("replaces _cl_ and drops the old signature, with the newest build tools' zipalign and apksigner", async () => {
    const files = join(folder, 'apk')
    await mkdir(join(files, 'META-INF'), { recursive: true })
    await mkdir(join(files, 'assets'), { recursive: true })
    await writeFile(join(files, 'META-INF', 'CERT.SF'), 'old signature')
    await writeFile(join(files, 'assets', 'game.txt'), 'kept')
    await writeFile(
      join(files, COMMAND_LINE_ENTRY),
      clFromCommandLine(['--xr-mode', 'off', '--', '--old']),
    )
    const apk = join(folder, 'game.apk')
    await writeReproducibleZip(
      ['META-INF/CERT.SF', 'assets/game.txt', COMMAND_LINE_ENTRY].map(name => ({
        nameInZip: name,
        sourcePath: join(files, name),
        executable: false,
      })),
      apk,
    )
    const sdk = join(folder, 'sdk')
    // Fake zipalign (-f -P 16 4 <in> <out>) and apksigner (sign ... --out <out> <in>) that copy <in> to <out>.
    await buildTool(sdk, '36.0.0', 'zipalign', 'cp "$5" "$6"')
    await buildTool(
      sdk,
      '36.0.0',
      'apksigner',
      'while [ "$1" != --out ]; do shift; done; cp "$3" "$2"',
    )
    await buildTool(sdk, '9.0.0', 'zipalign', 'exit 1')
    await buildTool(sdk, '9.0.0', 'apksigner', 'exit 1')
    const keystore = join(folder, 'debug.keystore')
    await writeFile(keystore, '')
    const out = join(folder, 'run.apk')

    const args = await writeApkWithCommandLine({
      apk,
      out,
      engineArguments: [],
      userArguments: ['--scene=res://bench/bench.tscn'],
      toolchain: { javaHome: join(folder, 'jdk'), androidHome: sdk },
      keystore: { path: keystore, alias: 'androiddebugkey', password: 'android' },
      env: process.env,
    })

    expect(args).toEqual(['--xr-mode', 'off', '--', '--scene=res://bench/bench.tscn'])
    const source = await fileSource(out)
    const entries = await readZipEntries(source)
    expect(entries.map(entry => entry.name).sort()).toEqual([COMMAND_LINE_ENTRY, 'assets/game.txt'])
    const commandLine = entries.find(entry => entry.name === COMMAND_LINE_ENTRY)
    if (commandLine === undefined) throw new Error('no _cl_')
    expect(commandLine.method).toBe('stored')
    expect(commandLineFromCl(await readZipEntryBytes(source, commandLine))).toEqual(args)
  })

  it('refuses a missing keystore with a ToolFailure', async () => {
    const writing = writeApkWithCommandLine({
      apk: join(folder, 'game.apk'),
      out: join(folder, 'run.apk'),
      engineArguments: [],
      userArguments: null,
      toolchain: { javaHome: folder, androidHome: folder },
      keystore: { path: join(folder, 'none.keystore'), alias: 'a', password: 'p' },
      env: process.env,
    })
    await expect(writing).rejects.toBeInstanceOf(ToolFailure)
    await expect(writing).rejects.toThrow(/no debug keystore at/)
  })
})
