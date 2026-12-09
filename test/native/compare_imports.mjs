// node --experimental-vm-modules --no-warnings test/native/compare_imports.mjs <typescript-native-tests>
// Compares the import scanner (src/shared/import_scanner.h) with V8 and TypeScript: for every .ts in test/, examples/
// and generator/, and the edge cases in test/native/scanner/, the specifiers it finds must be the module requests V8
// gives for this Node's strip-only output of the file (module.stripTypeScriptTypes, then vm.SourceTextModule's
// moduleRequests), and those it marks type-only must be the type-only import and export declarations of TypeScript's
// parser, in order. V8 gives each specifier once, so the requests are compared as sets. Exits 1 on a difference.
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire, stripTypeScriptTypes } from 'node:module'
import { join, relative } from 'node:path'
import vm from 'node:vm'

const [executable] = process.argv.slice(2)
if (!executable) {
  console.error('usage: node --experimental-vm-modules --no-warnings test/native/compare_imports.mjs <typescript-native-tests>')
  process.exit(2)
}
const ts = createRequire(import.meta.url)('typescript')
const root = join(import.meta.dirname, '../..')
// The scanner's known gap, which its header describes, is the only difference allowed.
const KNOWN_GAP = { file: 'test/native/scanner/known-gap.ts', missed: './after-of-division.ts' }

function typeScriptFiles(folder) {
  const files = []
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory() && !['node_modules', 'build', '.godot'].includes(entry.name)) files.push(...typeScriptFiles(path))
    else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) files.push(path)
  }
  return files
}

const files = ['test', 'examples', 'generator'].flatMap(folder => typeScriptFiles(join(root, folder))).sort()
const answered = spawnSync(executable, ['scan-imports'], { input: files.join('\n') + '\n', encoding: 'utf8' })
if (answered.status !== 0) {
  console.error(`${executable} scan-imports exited ${answered.status}: ${answered.stderr}`)
  process.exit(1)
}
const scanned = new Map(answered.stdout.trimEnd().split('\n').map(line => JSON.parse(line)).map(answer => [answer.file, answer]))

// The specifiers of the file's top-level `import type … from` and `export type … from`, in order.
function typeOnlySpecifiers(text) {
  const source = ts.createSourceFile('module.ts', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)
  const typeOnly = []
  for (const statement of source.statements) {
    const isTypeOnly = ts.isImportDeclaration(statement) ? statement.importClause?.isTypeOnly === true : ts.isExportDeclaration(statement) && statement.isTypeOnly
    if (isTypeOnly && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) typeOnly.push(statement.moduleSpecifier.text)
  }
  return typeOnly
}

const differences = []
let requests = 0
let typeOnlyImports = 0
for (const file of files) {
  const name = relative(root, file)
  const text = readFileSync(file, 'utf8')
  const expectedTypeOnly = typeOnlySpecifiers(text)
  const foundTypeOnly = scanned.get(file)?.type_only ?? []
  typeOnlyImports += expectedTypeOnly.length
  if (JSON.stringify(foundTypeOnly) !== JSON.stringify(expectedTypeOnly))
    differences.push(`${name}: type-only ${JSON.stringify(foundTypeOnly)}, TypeScript's ${JSON.stringify(expectedTypeOnly)}`)
  let expected
  try {
    expected = new vm.SourceTextModule(stripTypeScriptTypes(text, { mode: 'strip' }), { identifier: file }).moduleRequests.map(request => request.specifier)
  } catch (error) {
    differences.push(`${name}: V8 can't compile it: ${error instanceof Error ? error.message : String(error)}`)
    continue
  }
  const found = new Set(scanned.get(file)?.imports ?? [])
  requests += expected.length
  const missed = expected.filter(specifier => !found.has(specifier))
  const extra = [...found].filter(specifier => !expected.includes(specifier))
  const knownGap = name === KNOWN_GAP.file && missed.length === 1 && missed[0] === KNOWN_GAP.missed && extra.length === 0
  if (name === KNOWN_GAP.file && !knownGap) differences.push(`${name}: expected only the known gap, ${KNOWN_GAP.missed} missed; missed ${JSON.stringify(missed)}, extra ${JSON.stringify(extra)}`)
  else if (!knownGap && (missed.length > 0 || extra.length > 0)) differences.push(`${name}: missed ${JSON.stringify(missed)}, extra ${JSON.stringify(extra)}`)
}
console.log(`V8 ${process.versions.v8} and TypeScript ${ts.version}: ${files.length} files, ${requests} module requests, ${typeOnlyImports} type-only imports, the scanner's known gap aside: ${differences.length} differences`)
for (const line of differences) console.log(`  ${line}`)
process.exit(differences.length === 0 ? 0 : 1)
