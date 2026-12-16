// Isolates Godot's Android export settings under GODOT_HOME so exports never read or overwrite the
// developer's editor settings, while symlinking the host's export templates, Gradle cache, and
// ~/.android adb keys.
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import {
  type AndroidToolchain,
  androidEditorSettings,
  androidToolchainVariables,
  type DebugKeystore,
  debugKeystore,
  type EditorSettingsFile,
  type GodotHomeLayout,
  godotHomeLayout,
  godotToolEnvironment,
  writeGodotHome,
} from '@besuperstellar/stellar-build/android'
import { readGodotVersion } from '@besuperstellar/stellar-build/godot'
import { ToolFailure } from './tool-failure.ts'

// Absolute because Godot and Gradle read HOME and XDG_* from other working directories.
export const GODOT_HOME = resolve(import.meta.dirname, '../build/intermediate/godot-home')

const VARIABLE_PURPOSES = {
  ANDROID_HOME: 'the Android SDK',
  ANDROID_NDK_ROOT: 'the Android NDK (27.1 or later)',
  JAVA_HOME: 'a JDK 17',
} as const

export type AndroidVariable = keyof typeof VARIABLE_PURPOSES

export const ANDROID_VARIABLES: readonly AndroidVariable[] = [
  'ANDROID_HOME',
  'ANDROID_NDK_ROOT',
  'JAVA_HOME',
]

const TOOLCHAIN_VARIABLES: readonly AndroidVariable[] = ['ANDROID_HOME', 'JAVA_HOME']

export type GodotHomePlan = { layout: GodotHomeLayout; settings: EditorSettingsFile }

export function isAndroidVariable(name: string): name is AndroidVariable {
  return Object.hasOwn(VARIABLE_PURPOSES, name)
}

/** Checks that each variable in `names` is set in `env` and present in `folders` (passed in to keep checks pure). */
export function unusableFolderVariables(
  names: readonly AndroidVariable[],
  env: NodeJS.ProcessEnv,
  folders: ReadonlySet<string>,
): string[] {
  const problems: string[] = []
  for (const name of names) {
    const value = env[name] ?? ''
    if (value === '') problems.push(`${name} is not set: set it to ${VARIABLE_PURPOSES[name]}`)
    else if (!folders.has(value))
      problems.push(
        `${name} is ${value}, which is not a folder: set it to ${VARIABLE_PURPOSES[name]}`,
      )
  }
  return problems
}

export async function existingFolders(
  names: readonly AndroidVariable[],
  env: NodeJS.ProcessEnv,
): Promise<Set<string>> {
  const folders = new Set<string>()
  for (const name of names) {
    const value = env[name] ?? ''
    if (value === '') continue
    try {
      if ((await stat(value)).isDirectory()) folders.add(value)
    } catch {}
  }
  return folders
}

/**
 * Reads JAVA_HOME and ANDROID_HOME strictly from `env`, unlike stellar-build's
 * findAndroidToolchain, which searches fallback variables and default install paths.
 */
export function toolchainFromEnvironment(
  env: NodeJS.ProcessEnv,
): AndroidToolchain | { problems: string[] } {
  const javaHome = env.JAVA_HOME ?? ''
  const androidHome = env.ANDROID_HOME ?? ''
  if (javaHome !== '' && androidHome !== '') return { javaHome, androidHome }
  return { problems: unusableFolderVariables(TOOLCHAIN_VARIABLES, env, new Set()) }
}

/** Builds the isolated Godot home layout (`godotHome` must be absolute) and Android editor settings for `godotVersion`. */
export function planGodotHome(
  env: NodeJS.ProcessEnv,
  godotHome: string,
  toolchain: AndroidToolchain,
  keystore: DebugKeystore,
  godotVersion: string,
  platform: NodeJS.Platform = process.platform,
): GodotHomePlan {
  return {
    layout: godotHomeLayout(env, godotHome, platform),
    settings: androidEditorSettings(toolchain, keystore, godotVersion),
  }
}

export async function readAndroidToolchain(env: NodeJS.ProcessEnv): Promise<AndroidToolchain> {
  const problems = unusableFolderVariables(
    TOOLCHAIN_VARIABLES,
    env,
    await existingFolders(TOOLCHAIN_VARIABLES, env),
  )
  if (problems.length > 0) throw new ToolFailure(problems.join('\n'))
  const toolchain = toolchainFromEnvironment(env)
  if ('problems' in toolchain) throw new ToolFailure(toolchain.problems.join('\n'))
  return toolchain
}

/** Writes isolated Android editor settings under GODOT_HOME for `godot` and returns the subprocess environment. */
export async function prepareGodotExportEnvironment(
  godot: string,
  env: NodeJS.ProcessEnv,
): Promise<NodeJS.ProcessEnv> {
  const toolchain = await readAndroidToolchain(env)
  const plan = planGodotHome(
    env,
    GODOT_HOME,
    toolchain,
    debugKeystore(env, homedir()),
    await readGodotVersion(godot),
  )
  await writeGodotHome(plan.layout, plan.settings)
  return godotToolEnvironment(env, plan.layout, toolchain)
}

/**
 * Prepends JAVA_HOME/bin to PATH and sets Android SDK variables while keeping the host HOME
 * (unlike godotToolEnvironment), so adb finds the host's authorized keys in ~/.android.
 */
export function environmentWithJavaFirst(
  env: NodeJS.ProcessEnv,
  toolchain: AndroidToolchain,
): NodeJS.ProcessEnv {
  return {
    ...env,
    ...androidToolchainVariables(toolchain),
    PATH: [join(toolchain.javaHome, 'bin'), env.PATH ?? '']
      .filter(part => part !== '')
      .join(delimiter),
  }
}
