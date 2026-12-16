// Exports and runs the test suite and examples/hello across targets, writing logs and screenshots
// to build/test-results/<target>/.
// Unlike test/ (which symlinks build/addon), examples/hello receives a real `make install` into
// examples/hello/addons/typescript/ and runs its checks/ scripts just as an external game does.
// On the web, the suite runs in Chromium, Firefox, and WebKit, while examples/hello runs in
// Chromium for screenshot comparison.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { writeExtensionList } from '@besuperstellar/stellar-build/godot'
import { prepareGodotExportEnvironment } from '../../tools/android-environment.ts'
import { ToolFailure } from '../../tools/tool-failure.ts'
import { comparisonProblems, TOLERANCE } from './compare-exports.ts'
import { EXTENSION, hostLibrary, PRESET_NAMES, PROJECT } from './export-presets.ts'
import { godot, runGodot } from './godot-runs.ts'
import {
  descriptionOfResult,
  HELLO_END,
  helloProblems,
  helloShots,
  isPassing,
  type RunResult,
  readExpectedEvents,
  runResultFromLines,
  shotProblems,
  splitLines,
} from './run-logs.ts'

const HELLO = join(EXTENSION, 'examples', 'hello')
const HELLO_ADDON = join(HELLO, 'addons', 'typescript')
const SUITE_SCENE = 'res://suite.tscn'
// Passed after `--` so examples/hello/main.ts runs scripted inputs instead of waiting for a player.
export const HELLO_SCRIPTED = '--scripted'
const RUN_SECONDS = 180
const QUIT_SECONDS = 15
const SUITE_END = '[typescript-test] end'
const HELLO_EXPORTS = join(EXTENSION, 'build', 'hello')
const TEST_EXPORTS = join(EXTENSION, 'build', 'intermediate', 'test-exports')
const RESULTS = join(EXTENSION, 'build', 'test-results')
const STELLAR_BUILD = join(EXTENSION, 'node_modules', '.bin', 'stellar-build')

export const TARGETS = ['macos', 'linux', 'web', 'headless', 'android'] as const
export type Target = (typeof TARGETS)[number]
type Desktop = 'macos' | 'linux'

export type ExportedRun = { lines: string[]; result: RunResult }

/** Suite runs keyed by output log stem ("suite" on desktop, "suite-<browser>" on web). */
type SuiteRuns = ReadonlyMap<string, ExportedRun>

type TargetRuns = {
  suites: SuiteRuns
  hello: ExportedRun
  /** Exit status of test/web/run.sh (catches export-guard and skip-list failures outside browser console logs). */
  webStatus: number
}

export function isTarget(name: string): name is Target {
  return TARGETS.some(target => target === name)
}

export function exportedRun(lines: string[]): ExportedRun {
  return { lines, result: runResultFromLines(lines) }
}

export function renderingTargets(targets: readonly Target[]): Target[] {
  return targets.filter(target => target === 'macos' || target === 'linux' || target === 'web')
}

export function comparedTargets(targets: readonly Target[]): Target[] {
  const rendering = renderingTargets(targets)
  return rendering.length >= 2 ? rendering : []
}

export function exportFile(target: Desktop, out: string, name: string): string {
  return join(out, target === 'macos' ? `${name}.app` : `${name}.x86_64`)
}

// Uses Dummy audio so CI runners without an audio device emit no ALSA or CoreAudio errors.
export function desktopCommand(
  binary: string,
  userArgument: string,
  renders: boolean,
): [string, ...string[]] {
  const display = renders
    ? ['--rendering-method', 'gl_compatibility', '--rendering-driver', 'opengl3']
    : ['--headless']
  return [binary, ...display, '--audio-driver', 'Dummy', '--', userArgument]
}

export function runProblems(
  suites: SuiteRuns,
  hello: ExportedRun,
  expectedEvents: readonly string[],
  renders: boolean,
): string[] {
  const problems = [...suites]
    .filter(([, suite]) => !isPassing(suite.result))
    .map(([name, suite]) => `${name}.log: ${descriptionOfResult(suite.result)}`)
  problems.push(...helloProblems(hello.lines, expectedEvents))
  if (renders) problems.push(...shotProblems(helloShots(hello.lines)))
  return problems
}

export function targetProblems(
  runs: TargetRuns,
  expectedEvents: readonly string[],
  renders: boolean,
): string[] {
  const problems = runProblems(runs.suites, runs.hello, expectedEvents, renders)
  if (runs.webStatus !== 0) {
    problems.push(`test/web/run.sh exited ${runs.webStatus}; read its errors above`)
  }
  return problems
}

function fromExtension(path: string): string {
  return relative(EXTENSION, path)
}

function runInheriting(
  command: readonly [string, ...string[]],
  env: NodeJS.ProcessEnv = process.env,
  stdout: 'inherit' | 'ignore' = 'inherit',
): Promise<number> {
  const [program, ...args] = command
  const child = spawn(program, args, { env, stdio: ['ignore', stdout, 'inherit'] })
  return new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('exit', code => resolve(code ?? 1))
  })
}

function requireHelloAddon(platformFiles: string): void {
  for (const path of ['typescript.gdextension', platformFiles]) {
    if (!existsSync(join(HELLO_ADDON, path))) {
      throw new ToolFailure(
        `run-export: no ${fromExtension(join(HELLO_ADDON, path))}; make test-export installs it`,
      )
    }
  }
}

/**
 * Pre-writes .godot/extension_list.cfg to avoid Godot 4.7.2's first-import exit crash
 * (docs/contributing.md, "Godot 4.7.2's first-import crash"), then imports examples/hello and
 * writes declarations.json.
 */
async function importHello(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await writeExtensionList(HELLO)
  const steps: [string, string[]][] = [
    ['import', ['--import']],
    ['declarations writer', ['--editor', '--', '--write-declarations']],
  ]
  for (const [step, args] of steps) {
    const ran = await runGodot({
      command: [godot(), '--headless', '--path', HELLO, ...args],
      env,
      timeoutSeconds: null,
    })
    if (ran.status !== 0) {
      console.log(ran.lines.join('\n'))
      throw new ToolFailure(`run-export: the hello project's ${step} failed`)
    }
  }
}

async function exportThroughGuard(
  guard: string,
  project: string,
  exportOption: '--export-release' | '--export-debug',
  preset: string,
  exported: string,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  await rm(exported, { recursive: true, force: true })
  await mkdir(dirname(exported), { recursive: true })
  const ran = await runGodot({
    command: [
      'python3',
      guard,
      godot(),
      '--headless',
      '--path',
      project,
      exportOption,
      preset,
      exported,
    ],
    env,
    onLine: line => console.log(line),
    timeoutSeconds: null,
  })
  return ran.status ?? 1
}

async function exportHello(
  preset: string,
  exported: string,
  release = true,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  console.log(`run-export: exporting ${fromExtension(exported)} (${preset})`)
  const status = await exportThroughGuard(
    join(HELLO_ADDON, 'checks', 'godot_export.py'),
    HELLO,
    release ? '--export-release' : '--export-debug',
    preset,
    exported,
    env,
  )
  if (status !== 0) {
    throw new ToolFailure("run-export: the hello game's export failed; read its errors above")
  }
  if (!existsSync(exported)) {
    throw new ToolFailure(
      'run-export: Godot wrote no export of the hello game; read its errors above',
    )
  }
}

async function executable(target: Desktop, exported: string): Promise<string> {
  if (target === 'linux') return exported
  const folder = join(exported, 'Contents', 'MacOS')
  const binaries = (await readdir(folder)).sort()
  const [binary] = binaries
  if (binaries.length !== 1 || binary === undefined) {
    throw new ToolFailure(
      `run-export: expected one executable in ${folder}, found ${binaries.length}`,
    )
  }
  return join(folder, binary)
}

async function exportTestProject(target: Desktop, exported: string): Promise<void> {
  const library = hostLibrary(process.platform)
  if (!existsSync(library)) {
    throw new ToolFailure(`run-export: no ${fromExtension(library)}; make builds it`)
  }
  const imported = await runInheriting([join(PROJECT, 'import.sh')], {
    ...process.env,
    GODOT: godot(),
  })
  if (imported !== 0) throw new ToolFailure(`run-export: test/import.sh exited ${imported}`)
  const preset = PRESET_NAMES[target]
  console.log(`run-export: exporting ${fromExtension(exported)} (${preset}, release)`)
  const status = await exportThroughGuard(
    join(EXTENSION, 'build', 'addon', 'checks', 'godot_export.py'),
    PROJECT,
    '--export-release',
    preset,
    exported,
    process.env,
  )
  if (status !== 0) throw new ToolFailure('run-export: the export failed; read its errors above')
  if (!existsSync(exported))
    throw new ToolFailure('run-export: Godot wrote no export; read its errors above')
}

async function runUntilEnd(command: [string, ...string[]], endLine: string): Promise<ExportedRun> {
  console.log(`run-export: ${command.join(' ')}`)
  const ran = await runGodot({
    command,
    endLine,
    quitSeconds: QUIT_SECONDS,
    timeoutSeconds: RUN_SECONDS,
  })
  return exportedRun(ran.lines)
}

async function runDesktop(target: Desktop): Promise<TargetRuns> {
  requireHelloAddon(`bin/${basename(hostLibrary(process.platform))}`)
  const suiteExport = exportFile(target, join(TEST_EXPORTS, target), 'typescript-test')
  await exportTestProject(target, suiteExport)
  await importHello()
  const helloExport = exportFile(target, join(HELLO_EXPORTS, target), 'hello')
  await exportHello(PRESET_NAMES[target], helloExport)
  const suite = await runUntilEnd(
    desktopCommand(await executable(target, suiteExport), `--scene=${SUITE_SCENE}`, false),
    SUITE_END,
  )
  const hello = await runUntilEnd(
    desktopCommand(await executable(target, helloExport), HELLO_SCRIPTED, true),
    HELLO_END,
  )
  return { suites: new Map([['suite', suite]]), hello, webStatus: 0 }
}

async function runHeadless(): Promise<TargetRuns> {
  requireHelloAddon(`bin/${basename(hostLibrary(process.platform))}`)
  await importHello()
  const hello = await runUntilEnd(
    [godot(), '--headless', '--audio-driver', 'Dummy', '--path', HELLO, '--', HELLO_SCRIPTED],
    HELLO_END,
  )
  return { suites: new Map(), hello, webStatus: 0 }
}

async function checkHelloApk(apk: string): Promise<number> {
  requireHelloAddon('bin/libtypescript.android.arm64.so')
  const env = await prepareGodotExportEnvironment(godot(), process.env)
  await importHello(env)
  await exportHello(PRESET_NAMES.android, apk, false, env)
  return runInheriting(['python3', join(HELLO_ADDON, 'checks', 'apk_typescript.py'), apk])
}

function checkTestProjectApk(): Promise<number> {
  return runInheriting(
    ['python3', join(PROJECT, 'android', 'run_on_android.py'), '--export-only'],
    {
      ...process.env,
      GODOT: godot(),
    },
  )
}

async function webRun(log: string): Promise<ExportedRun> {
  let text: string
  try {
    text = await readFile(log, 'utf8')
  } catch {
    return exportedRun([])
  }
  return exportedRun(splitLines(text))
}

async function serveWeb(folder: string) {
  const server = spawn(STELLAR_BUILD, ['serve-web', folder, '--port', '0'], {
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  server.stdout.setEncoding('utf8')
  // serve-web prints its listening URL (http://127.0.0.1:<port>) on its first stdout line.
  const address = await new Promise<string>(resolve => {
    let pending = ''
    server.stdout.on('data', (chunk: string) => {
      pending += chunk
      const end = pending.indexOf('\n')
      if (end !== -1) resolve(pending.slice(0, end).trim())
    })
    server.stdout.on('close', () => resolve(pending.trim()))
    server.on('error', () => resolve(''))
  })
  return { address, server }
}

async function runWeb(out: string): Promise<TargetRuns> {
  requireHelloAddon('bin/libtypescript.web.wasm32.wasm')
  // Clear prior console-*.log files so an aborted browser run cannot reuse stale logs.
  const consoleLogs = async () =>
    (await readdir(out)).filter(name => /^console-.*\.log$/.test(name))
  for (const log of await consoleLogs()) await rm(join(out, log))
  const webStatus = await runInheriting([join(PROJECT, 'web', 'run.sh'), SUITE_SCENE], {
    ...process.env,
    GODOT: godot(),
  })
  const scene = basename(SUITE_SCENE, '.tscn')
  const suiteLogs = (await consoleLogs())
    .filter(name => name.startsWith(`console-${scene}-`))
    .sort()
  const suites = new Map<string, ExportedRun>()
  for (const log of suiteLogs) {
    suites.set(basename(log, '.log').slice('console-'.length), await webRun(join(out, log)))
  }
  // Record an empty failing suite entry if test/web/run.sh aborted before launching any browser.
  if (suites.size === 0) suites.set('suite', exportedRun([]))
  const helloExport = join(HELLO_EXPORTS, 'web')
  const helloLog = join(out, 'hello-console.log')
  await rm(helloLog, { force: true })
  await rm(helloExport, { recursive: true, force: true })
  await importHello()
  await exportHello(PRESET_NAMES.web, join(helloExport, 'index.html'))
  const { address, server } = await serveWeb(helloExport)
  try {
    if (!address.startsWith('http://127.0.0.1:')) {
      throw new ToolFailure(
        `run-export: stellar-build serve-web did not start: ${JSON.stringify(address)}`,
      )
    }
    await runInheriting(
      [
        process.execPath,
        join(PROJECT, 'web', 'run_browser.mjs'),
        'chromium',
        `${address}/index.html?scripted`,
        helloLog,
      ],
      process.env,
      'ignore',
    )
  } finally {
    const exited = new Promise(resolve => {
      if (server.exitCode !== null || server.signalCode !== null) resolve(null)
      else server.on('exit', resolve)
    })
    server.kill('SIGKILL')
    await exited
  }
  return { suites, hello: await webRun(helloLog), webStatus }
}

async function keep(out: string, suites: SuiteRuns, hello: ExportedRun): Promise<void> {
  await mkdir(out, { recursive: true })
  for (const [name, suite] of suites)
    await writeFile(join(out, `${name}.log`), `${suite.lines.join('\n')}\n`)
  await writeFile(join(out, 'hello.log'), `${hello.lines.join('\n')}\n`)
  const shots = join(out, 'shots')
  await rm(shots, { recursive: true, force: true })
  await mkdir(shots)
  for (const [name, png] of helloShots(hello.lines))
    await writeFile(join(shots, `${name}.png`), png)
}

async function runRendering(target: Exclude<Target, 'android'>, out: string): Promise<TargetRuns> {
  switch (target) {
    case 'web':
      return runWeb(out)
    case 'headless':
      return runHeadless()
    case 'macos':
    case 'linux':
      return runDesktop(target)
    default: {
      const _exhaustive: never = target
      return _exhaustive
    }
  }
}

async function runTarget(target: Target, out: string): Promise<number> {
  await mkdir(out, { recursive: true })
  if (target === 'android') {
    const apk = join(HELLO_EXPORTS, 'android', 'hello.apk')
    const statuses = [await checkHelloApk(apk), await checkTestProjectApk()]
    const passed = statuses.every(status => status === 0)
    console.log(
      `run-export: android: ${passed ? 'passed' : 'FAILED'}: the hello game's APK, ${apk}, and the test ` +
        `project's, ${join(TEST_EXPORTS, 'android', 'typescript-test.apk')}`,
    )
    return passed ? 0 : 1
  }
  const runs = await runRendering(target, out)
  await keep(out, runs.suites, runs.hello)
  for (const [name, suite] of runs.suites) {
    console.log(`run-export: ${target}: ${name}: ${descriptionOfResult(suite.result)}`)
  }
  const problems = targetProblems(runs, await readExpectedEvents(), target !== 'headless')
  for (const problem of problems) console.error(`run-export: ${target}: ${problem}`)
  if (problems.length > 0) return 1
  console.log(`run-export: ${target}: passed; logs and shots in ${out}`)
  return 0
}

export async function runTargets(targets: readonly Target[]): Promise<number> {
  const failed: string[] = []
  for (const target of targets) {
    if ((await runTarget(target, join(RESULTS, target))) !== 0) failed.push(target)
  }
  const compared = comparedTargets(targets)
  if (compared.length > 0) {
    const problems = await comparisonProblems(compared.map(target => join(RESULTS, target)))
    for (const problem of problems) console.error(`run-export: the screenshots: ${problem}`)
    if (problems.length > 0) failed.push("the screenshots' comparison")
    else
      console.log(
        `run-export: the screenshots of ${compared.join(', ')} are equal within ${TOLERANCE}`,
      )
  }
  if (failed.length > 0) {
    console.error(`run-export: failed: ${failed.join(', ')}`)
    return 1
  }
  return 0
}
