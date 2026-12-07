// node test/types/check.mjs
// Type-checks game-imports-plugin/, a game's program whose file imports an editor plugin's, and expects exactly the
// errors godot.d.ts gives the plugin's files there: they use editor classes and singletons as values, which only
// godot-editor.d.ts declares. Each expected error is its code with its file, so a broken tsconfig.json or a missing
// godot.d.ts can't pass for them. Exits 1 on a difference.
import { createRequire } from 'node:module'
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
