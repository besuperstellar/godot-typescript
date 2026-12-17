// node test/types/check.mjs
// Type-checks game-imports-plugin/, a game's program whose file imports an editor plugin's, and expects exactly the
// errors godot.d.ts gives the plugin's files there: they use editor classes and singletons as values, which only
// godot-editor.d.ts declares. Each expected error is its code with its file, so a broken tsconfig.json or a missing
// godot.d.ts can't pass for them. Also type-checks temporary .worker.ts files under worker/tsconfig.json (written
// outside the project so exports do not fail) to verify that importing 'godot' produces TS2307 and bare
// openSharedMemory produces TS2304. Exits 1 on any difference.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ts = createRequire(import.meta.url)('typescript')
const here = dirname(fileURLToPath(import.meta.url))
const program = join(here, 'game-imports-plugin')

const TYPE_ONLY_IMPORT = 'TS1484' // an editor class imported as a value
const NO_EXPORTED_MEMBER = 'TS2724' // EditorInterface
const TYPE_USED_AS_VALUE = 'TS2693'
const NAMESPACE_USED_AS_VALUE = 'TS2708' // EditorPlugin, whose enums' namespace is all godot.d.ts has as a value
const OVERRIDE_WITHOUT_BASE = 'TS4112' // script()'s base is an error, so a method has nothing to override
const NO_SUCH_PROPERTY = 'TS2339'
const EXPECTED = [
  `plugin/android-export.ts: ${TYPE_ONLY_IMPORT}`,
  `plugin/android-export.ts: ${TYPE_ONLY_IMPORT}`,
  `plugin/android-export.ts: ${TYPE_USED_AS_VALUE}`,
  `plugin/android-export.ts: ${TYPE_USED_AS_VALUE}`,
  `plugin/android-export.ts: ${OVERRIDE_WITHOUT_BASE}`,
  `plugin/android-export.ts: ${OVERRIDE_WITHOUT_BASE}`,
  `plugin/android-export.ts: ${NO_SUCH_PROPERTY}`,
  `plugin/plugin.ts: ${NO_EXPORTED_MEMBER}`,
  `plugin/plugin.ts: ${TYPE_ONLY_IMPORT}`,
  `plugin/plugin.ts: ${NAMESPACE_USED_AS_VALUE}`,
  `plugin/plugin.ts: ${NAMESPACE_USED_AS_VALUE}`,
  `plugin/plugin.ts: ${NAMESPACE_USED_AS_VALUE}`,
  `plugin/plugin.ts: ${OVERRIDE_WITHOUT_BASE}`,
  `plugin/plugin.ts: ${NO_SUCH_PROPERTY}`,
].sort()

const config = ts.getParsedCommandLineOfConfigFile(join(program, 'tsconfig.json'), {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: diagnostic => {
    console.error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
    process.exit(1)
  },
})
const diagnostics = [
  ...config.errors,
  ...ts.getPreEmitDiagnostics(ts.createProgram({ rootNames: config.fileNames, options: config.options })),
]
const found = diagnostics
  .map(diagnostic => `${diagnostic.file ? relative(here, diagnostic.file.fileName) : '(no file)'}: TS${diagnostic.code}`)
  .sort()
if (JSON.stringify(found) === JSON.stringify(EXPECTED)) {
  console.log(`[types] game code importing plugin code fails as expected: ${found.length} errors in the plugin's files`)
} else {
  console.error('[types] game-imports-plugin/: expected these errors:')
  for (const line of EXPECTED) console.error(`  ${line}`)
  console.error('and found:')
  for (const diagnostic of diagnostics) console.error(`  ${ts.formatDiagnostic(diagnostic, ts.createCompilerHost(config.options)).trim()}`)
  process.exit(1)
}

const NO_SUCH_MODULE = 'TS2307'
const NO_SUCH_NAME = 'TS2304'
const workerFolder = mkdtempSync(join(tmpdir(), 'types-worker-'))
try {
  const workerConfig = JSON.parse(readFileSync(join(here, 'worker', 'tsconfig.json'), 'utf8'))
  workerConfig.include = ['*.ts', join(here, '..', 'addons', 'typescript', 'types', 'godot-worker.d.ts')]
  writeFileSync(join(workerFolder, 'tsconfig.json'), JSON.stringify(workerConfig))
  writeFileSync(join(workerFolder, 'imports-godot.worker.ts'), "import { Node } from 'godot';\n\npostMessage(String(Node));\n")
  // Bare openSharedMemory would throw ReferenceError on the web; godot-worker.d.ts exposes only self.openSharedMemory.
  writeFileSync(join(workerFolder, 'bare-shared-memory.worker.ts'), "openSharedMemory?.('audio');\n\nexport {};\n")
  const parsed = ts.getParsedCommandLineOfConfigFile(join(workerFolder, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => process.exit(1) })
  const workerDiagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options }))]
  const workerFound = workerDiagnostics.map(diagnostic => `${diagnostic.file ? relative(workerFolder, diagnostic.file.fileName) : '(no file)'}: TS${diagnostic.code}`).sort()
  const workerExpected = [`bare-shared-memory.worker.ts: ${NO_SUCH_NAME}`, `imports-godot.worker.ts: ${NO_SUCH_MODULE}`]
  if (JSON.stringify(workerFound) === JSON.stringify(workerExpected)) {
    console.log("[types] a worker's module importing 'godot', or naming openSharedMemory bare, fails as expected: godot-worker.d.ts declares no module 'godot' and no global openSharedMemory")
  } else {
    console.error(`[types] a worker's modules: expected only ${workerExpected.join(' and ')}, and found:`)
    for (const diagnostic of workerDiagnostics) console.error(`  ${ts.formatDiagnostic(diagnostic, ts.createCompilerHost(parsed.options)).trim()}`)
    process.exitCode = 1
  }
} finally {
  rmSync(workerFolder, { recursive: true, force: true })
}
