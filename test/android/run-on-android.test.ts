import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  inputsDigest,
  readCommandLine,
  runUserArguments,
  userFileCommands,
} from './run-on-android.ts'

const COMMAND = join(import.meta.dirname, 'run-on-android-command.ts')

describe('runUserArguments', () => {
  it('runs the default scene, the suite, with no arguments', () => {
    expect(runUserArguments('', '', [])).toEqual([])
  })

  it("puts a scene before the run's own arguments", () => {
    expect(runUserArguments('res://bunnymark/bunnymark.tscn', '', ['--mode=manager'])).toEqual([
      '--scene=res://bunnymark/bunnymark.tscn',
      '--mode=manager',
    ])
  })

  it('asks the inspector for port 0', () => {
    expect(runUserArguments('res://debugger/target.tscn', 'inspect-brk', [])).toEqual([
      '--scene=res://debugger/target.tscn',
      '--inspect-brk=0',
    ])
    expect(runUserArguments('', 'inspect', ['--x'])).toEqual(['--x', '--inspect=0'])
  })
})

describe('userFileCommands', () => {
  it("tests a user file, then reads it through run-as from the app's files folder", () => {
    expect(userFileCommands('bunnymark/typescript-manager.json')).toEqual({
      exists: [
        'shell',
        'run-as',
        'com.adaptivelearninglabs.typescript.test',
        'test',
        '-f',
        'files/bunnymark/typescript-manager.json',
      ],
      cat: [
        'exec-out',
        'run-as',
        'com.adaptivelearninglabs.typescript.test',
        'cat',
        'files/bunnymark/typescript-manager.json',
      ],
    })
  })
})

describe('inputsDigest', () => {
  let extension = ''
  beforeEach(async () => {
    extension = await mkdtemp(join(tmpdir(), 'run-on-android-test-'))
  })
  afterEach(async () => {
    await rm(extension, { recursive: true, force: true })
  })

  it('changes with a project file or a library, not .godot/, android/, bytecode or a linked folder', async () => {
    const project = join(extension, 'test')
    for (const folder of ['export/__pycache__', '.godot', 'android', 'addons']) {
      await mkdir(join(project, folder), { recursive: true })
    }
    await writeFile(join(project, 'hello.ts'), 'a')
    const library = join(extension, 'lib.so')
    await writeFile(library, 'lib')
    const addon = join(extension, 'addon')
    await mkdir(addon)
    await symlink(addon, join(project, 'addons', 'typescript'))
    const digest = () => inputsDigest(extension, project, [library])

    const before = await digest()
    await writeFile(join(project, 'export', '__pycache__', 'run_logs.cpython-313.pyc'), 'pyc')
    await writeFile(join(project, '.godot', 'uid_cache.bin'), 'uid')
    await writeFile(join(project, 'android', 'run-on-android.ts'), 'runner')
    await writeFile(join(addon, 'typescript.gdextension'), 'linked')
    expect(await digest()).toBe(before)
    await writeFile(join(project, 'hello.ts'), 'b')
    const edited = await digest()
    expect(edited).not.toBe(before)
    await writeFile(library, 'lib2')
    expect(await digest()).not.toBe(edited)
  })
})

describe('readCommandLine', () => {
  it('runs the suite on the USB device by default', () => {
    expect(readCommandLine([])).toEqual({
      kind: 'run',
      run: {
        target: { kind: 'usb' },
        scene: '',
        inspect: '',
        localPort: 0,
        session: { kind: 'none' },
        pull: [],
        pullTo: '',
        userArguments: [],
      },
    })
  })

  it('takes the arguments after -- as user arguments, and a session asks for the inspector', () => {
    const commandLine = readCommandLine([
      '--device',
      'emulator',
      '--scene',
      'res://debugger/target.tscn',
      '--while-running',
      'node probe.mjs',
      '--',
      '--scene',
      '--export-only',
    ])
    expect(commandLine).toMatchObject({
      kind: 'run',
      run: {
        target: { kind: 'emulator' },
        inspect: 'inspect',
        session: { kind: 'while-running', command: 'node probe.mjs' },
        userArguments: ['--scene', '--export-only'],
      },
    })
  })

  it('refuses the options of a run with --export-only', () => {
    expect(readCommandLine(['--export-only', '--scene', 'res://suite.tscn'])).toEqual({
      kind: 'wrong',
      problem: '--export-only runs nothing: drop --scene',
    })
    expect(readCommandLine(['--export-only', '--device', 'emulator'])).toEqual({
      kind: 'export-only',
    })
  })

  it('refuses --pull without --pull-to, and two inspectors or sessions', () => {
    expect(readCommandLine(['--pull', 'a.json'])).toMatchObject({ kind: 'wrong' })
    expect(readCommandLine(['--inspect', '--inspect-brk'])).toMatchObject({ kind: 'wrong' })
    expect(readCommandLine(['--while-running', 'x', '--until-interrupted'])).toMatchObject({
      kind: 'wrong',
    })
    expect(readCommandLine(['--local-port', 'x'])).toMatchObject({ kind: 'wrong' })
    expect(readCommandLine(['--unknown'])).toMatchObject({ kind: 'wrong' })
  })
})

describe('run-on-android-command.ts', () => {
  it('exits 2 for --export-only with the options of a run, and 0 for --help', () => {
    const refused = spawnSync(
      process.execPath,
      [COMMAND, '--export-only', '--scene', 'res://suite.tscn'],
      {
        encoding: 'utf8',
      },
    )
    expect(refused.status).toBe(2)
    expect(refused.stderr).toContain('--export-only runs nothing: drop --scene')
    const help = spawnSync(process.execPath, [COMMAND, '--help'], { encoding: 'utf8' })
    expect(help.status).toBe(0)
    expect(help.stdout).toMatch(/^usage: run-on-android-command\.ts/)
  })

  it('prints a ToolFailure as its message alone, with no stack, and exits 1', () => {
    const run = spawnSync(process.execPath, [COMMAND, '--export-only'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '' },
    })
    expect(run.status).toBe(1)
    expect(run.stderr).toBe(
      'ANDROID_HOME is not set: set it to the Android SDK\nJAVA_HOME is not set: set it to a JDK 17\n',
    )
  })
})
