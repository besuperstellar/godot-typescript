// Copies project/ into a scratch directory with build/addon/ symlinked as addons/typescript and the
// native_bridge_peer library built under build/intermediate/cmake/<preset>/ (host preset by default;
// run_tsan.sh passes --build tsan), then runs native-bridge-suite.tscn headless with --verbose.
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { platform, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { ToolFailure } from '../../tools/tool-failure.ts'
import { runGodot } from '../websocket/run-websocket.ts'
import { extensionList, peerExtension, runProblems, SCENE } from './run-native-bridge.ts'

const ROOT = resolve(import.meta.dirname, '../..')
// Under ThreadSanitizer the suite takes about a minute; on a normal build, seconds.
const TIMEOUT_MS = 15 * 60 * 1000
const LAST_LINES = 40

async function runNativeBridgeSuite(signal: AbortSignal): Promise<number> {
  const host = platform() === 'darwin' ? 'macos' : 'linux'
  const { values } = parseArgs({ options: { build: { type: 'string', default: host } } })
  const library = join(
    ROOT,
    'build/intermediate/cmake',
    values.build,
    host === 'macos' ? 'libnative_bridge_peer.dylib' : 'libnative_bridge_peer.so',
  )
  if (!existsSync(library)) {
    throw new ToolFailure(
      `run-native-bridge: no ${library}: make builds it, with the ${host} preset`,
    )
  }
  const godot = process.env.GODOT ?? 'godot'
  const project = await mkdtemp(join(tmpdir(), 'native-bridge-suite-'))
  try {
    await cp(join(import.meta.dirname, 'project'), project, { recursive: true })
    await mkdir(join(project, 'addons/native_bridge_peer'), { recursive: true })
    await symlink(join(ROOT, 'build/addon'), join(project, 'addons/typescript'))
    await writeFile(
      join(project, 'addons/native_bridge_peer/native_bridge_peer.gdextension'),
      peerExtension(library),
    )
    await mkdir(join(project, '.godot'))
    await writeFile(join(project, '.godot/extension_list.cfg'), extensionList())
    // An editor's import writes it; a template build, such as the TSan Godot, errors at start without it.
    await writeFile(join(project, '.godot/global_script_class_cache.cfg'), 'list=[]\n')
    const args = ['--headless', '--verbose', '--path', project, SCENE]
    const { lines, exit } = await runGodot({
      godot,
      args,
      env: process.env,
      timeoutMs: TIMEOUT_MS,
      signal,
    })
    const problems = runProblems(lines, exit)
    if (problems.length === 0) {
      console.log('native-bridge: the shared-memory bridge tests passed')
      return 0
    }
    // Omit Godot's --verbose StringName leak dump when printing failure context.
    const output = lines.filter(line => !/^(Orphan )?StringName: /.test(line))
    console.error('the last lines of its output:')
    for (const line of output.slice(-LAST_LINES)) console.error(`  ${line}`)
    for (const problem of problems) console.error(`native-bridge: ${problem}`)
    return 1
  } finally {
    await rm(project, { recursive: true, force: true })
  }
}

const interrupt = new AbortController()
for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => interrupt.abort(name))
try {
  process.exitCode = await runNativeBridgeSuite(interrupt.signal)
} catch (error) {
  if (!(error instanceof ToolFailure)) throw error
  console.error(error.message)
  process.exitCode = 1
}
