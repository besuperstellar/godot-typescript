import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { debugKeystore } from '@besuperstellar/stellar-build/android'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ANDROID_VARIABLES,
  environmentWithJavaFirst,
  existingFolders,
  GODOT_HOME,
  planGodotHome,
  prepareGodotExportEnvironment,
  readAndroidToolchain,
  toolchainFromEnvironment,
  unusableFolderVariables,
} from './android-environment.ts'
import { ToolFailure } from './tool-failure.ts'

const COMMAND = join(import.meta.dirname, 'android-environment-command.ts')
const KEYSTORE = { path: '/keys/a "b" \\c.keystore', alias: 'androiddebugkey', password: 'android' }

// Expected Godot 4 .tres serialization for paths containing quotes and backslashes.
const PYTHON_EDITOR_SETTINGS =
  '[gd_resource type="EditorSettings" format=3]\n\n[resource]\n' +
  'export/android/java_sdk_path = "/jdk \\"17\\""\n' +
  'export/android/android_sdk_path = "/sdk"\n' +
  'export/android/debug_keystore = "/keys/a \\"b\\" \\\\c.keystore"\n' +
  'export/android/debug_keystore_user = "androiddebugkey"\n' +
  'export/android/debug_keystore_pass = "android"\n'

let folder = ''
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'android-environment-'))
})
afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

describe('unusableFolderVariables', () => {
  it('names an unset variable with what it should hold', () => {
    expect(unusableFolderVariables(['ANDROID_NDK_ROOT'], {}, new Set())).toEqual([
      'ANDROID_NDK_ROOT is not set: set it to the Android NDK (27.1 or later)',
    ])
  })

  it('names a variable that names no folder with its value', () => {
    expect(
      unusableFolderVariables(['JAVA_HOME'], { JAVA_HOME: '/no/such/jdk' }, new Set()),
    ).toEqual(['JAVA_HOME is /no/such/jdk, which is not a folder: set it to a JDK 17'])
  })

  it('accepts variables that name folders', () => {
    const env = { ANDROID_HOME: '/sdk', ANDROID_NDK_ROOT: '/ndk', JAVA_HOME: '/jdk' }
    expect(
      unusableFolderVariables(ANDROID_VARIABLES, env, new Set(['/sdk', '/ndk', '/jdk'])),
    ).toEqual([])
  })
})

describe('existingFolders', () => {
  it('holds the values that name a folder, and no file or missing path', async () => {
    const file = join(folder, 'file')
    await writeFile(file, '')
    const env = { ANDROID_HOME: folder, ANDROID_NDK_ROOT: file, JAVA_HOME: join(folder, 'missing') }
    expect(await existingFolders(ANDROID_VARIABLES, env)).toEqual(new Set([folder]))
  })
})

describe('readAndroidToolchain', () => {
  it('reads the toolchain when JAVA_HOME and ANDROID_HOME name folders, and names each that does not', async () => {
    expect(await readAndroidToolchain({ JAVA_HOME: folder, ANDROID_HOME: folder })).toEqual({
      javaHome: folder,
      androidHome: folder,
    })
    await expect(
      readAndroidToolchain({ JAVA_HOME: folder, ANDROID_HOME: join(folder, 'missing') }),
    ).rejects.toThrow(`ANDROID_HOME is ${join(folder, 'missing')}, which is not a folder`)
  })
})

describe('toolchainFromEnvironment', () => {
  it('reads JAVA_HOME and ANDROID_HOME only', () => {
    expect(
      toolchainFromEnvironment({
        JAVA_HOME: '/jdk',
        ANDROID_HOME: '/sdk',
        ANDROID_SDK_ROOT: '/other-sdk',
      }),
    ).toEqual({ javaHome: '/jdk', androidHome: '/sdk' })
    expect(toolchainFromEnvironment({ JAVA_HOME_17: '/jdk', ANDROID_SDK_ROOT: '/sdk' })).toEqual({
      problems: [
        'ANDROID_HOME is not set: set it to the Android SDK',
        'JAVA_HOME is not set: set it to a JDK 17',
      ],
    })
  })
})

describe('planGodotHome', () => {
  const toolchain = { javaHome: '/jdk "17"', androidHome: '/sdk' }

  it("writes the Python tools' editor settings, and shutdown_adb_on_exit", () => {
    const plan = planGodotHome(
      { HOME: '/home/a' },
      '/repo/godot-home',
      toolchain,
      KEYSTORE,
      '4.7.2.stable',
    )
    expect(plan.settings).toEqual({
      fileName: 'editor_settings-4.7.tres',
      text: `${PYTHON_EDITOR_SETTINGS}export/android/shutdown_adb_on_exit = false\n`,
    })
  })

  it("uses HOME on macOS, with links to the developer's templates and ~/.android", () => {
    const home = '/repo/godot-home'
    const { layout } = planGodotHome(
      { HOME: '/home/a' },
      home,
      toolchain,
      KEYSTORE,
      '4.7.2',
      'darwin',
    )
    const godot = `${home}/Library/Application Support/Godot`
    expect(layout).toEqual({
      godotHome: home,
      environment: { HOME: home },
      settingsFolder: godot,
      links: [
        {
          path: `${godot}/export_templates`,
          target: '/home/a/Library/Application Support/Godot/export_templates',
        },
        { path: `${home}/.android`, target: '/home/a/.android' },
      ],
      gradleUserHome: '/home/a/.gradle',
    })
  })

  it("uses the XDG folders on Linux, with links to the developer's templates and ~/.android", () => {
    const home = '/repo/godot-home'
    const plan = (env: NodeJS.ProcessEnv) =>
      planGodotHome(env, home, toolchain, KEYSTORE, '4.7.2', 'linux').layout
    expect(plan({ HOME: '/home/a' })).toEqual({
      godotHome: home,
      environment: { XDG_CONFIG_HOME: `${home}/config`, XDG_DATA_HOME: `${home}/data` },
      settingsFolder: `${home}/config/godot`,
      links: [
        {
          path: `${home}/data/godot/export_templates`,
          target: '/home/a/.local/share/godot/export_templates',
        },
        { path: `${home}/.android`, target: '/home/a/.android' },
      ],
      gradleUserHome: '/home/a/.gradle',
    })
    expect(plan({ HOME: '/home/a', XDG_DATA_HOME: '/data' }).links[0]?.target).toBe(
      '/data/godot/export_templates',
    )
  })

  it("signs with Godot's keystore variables, else Android's standard debug keystore", () => {
    const settingsText = (env: NodeJS.ProcessEnv) =>
      planGodotHome(env, GODOT_HOME, toolchain, debugKeystore(env, '/home/a'), '4.7').settings.text
    const godots = settingsText({
      GODOT_ANDROID_KEYSTORE_DEBUG_PATH: '/env.keystore',
      GODOT_ANDROID_KEYSTORE_DEBUG_USER: 'someone',
      GODOT_ANDROID_KEYSTORE_DEBUG_PASSWORD: 'secret',
    })
    expect(godots).toContain('export/android/debug_keystore = "/env.keystore"\n')
    expect(godots).toContain('export/android/debug_keystore_user = "someone"\n')
    expect(godots).toContain('export/android/debug_keystore_pass = "secret"\n')
    const standard = settingsText({})
    expect(standard).toContain(
      'export/android/debug_keystore = "/home/a/.android/debug.keystore"\n',
    )
    expect(standard).toContain('export/android/debug_keystore_user = "androiddebugkey"\n')
    expect(standard).toContain('export/android/debug_keystore_pass = "android"\n')
  })
})

describe('GODOT_HOME', () => {
  it("is absolute, in the repository's build folder", () => {
    expect(GODOT_HOME).toBe(resolve(import.meta.dirname, '..', 'build/intermediate/godot-home'))
  })
})

describe('prepareGodotExportEnvironment', () => {
  it('names each unusable variable in a ToolFailure before it runs Godot', async () => {
    const preparing = prepareGodotExportEnvironment(join(folder, 'no-godot'), {
      JAVA_HOME: join(folder, 'missing'),
    })
    await expect(preparing).rejects.toBeInstanceOf(ToolFailure)
    await expect(preparing).rejects.toThrow(
      'ANDROID_HOME is not set: set it to the Android SDK\n' +
        `JAVA_HOME is ${join(folder, 'missing')}, which is not a folder: set it to a JDK 17`,
    )
  })
})

describe('environmentWithJavaFirst', () => {
  it("puts JAVA_HOME's bin first, names the SDK twice, and leaves HOME alone", () => {
    const env = { PATH: '/usr/bin', HOME: '/home/a', OTHER: '1', ANDROID_SDK_ROOT: '/other-sdk' }
    expect(environmentWithJavaFirst(env, { javaHome: '/jdk', androidHome: '/sdk' })).toEqual({
      PATH: `/jdk/bin${delimiter}/usr/bin`,
      HOME: '/home/a',
      OTHER: '1',
      JAVA_HOME: '/jdk',
      ANDROID_HOME: '/sdk',
      ANDROID_SDK_ROOT: '/sdk',
    })
  })
})

describe('android-environment-command.ts', () => {
  function check(
    args: string[],
    env: NodeJS.ProcessEnv,
  ): { status: number | null; stderr: string } {
    const run = spawnSync(process.execPath, [COMMAND, ...args], { encoding: 'utf8', env })
    return { status: run.status, stderr: run.stderr }
  }

  it('exits 0 when each variable names a folder', () => {
    expect(
      check(['check', 'ANDROID_HOME', 'JAVA_HOME'], { ANDROID_HOME: folder, JAVA_HOME: folder }),
    ).toEqual({
      status: 0,
      stderr: '',
    })
  })

  it('exits 1 naming a missing variable', () => {
    expect(check(['check', 'ANDROID_NDK_ROOT'], {})).toEqual({
      status: 1,
      stderr: 'ANDROID_NDK_ROOT is not set: set it to the Android NDK (27.1 or later)\n',
    })
  })

  it('exits 2 on an unknown variable, no variable, or another command', () => {
    for (const args of [['check', 'ANDROID_SDK'], ['check'], ['list', 'ANDROID_HOME'], []]) {
      const run = check(args, { ANDROID_HOME: folder })
      expect(run.status).toBe(2)
      expect(run.stderr).toMatch(/^usage: android-environment-command\.ts check <variable>\.\.\./)
    }
  })
})
