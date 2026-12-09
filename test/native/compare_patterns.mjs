// node test/native/compare_patterns.mjs <typescript-native-tests>
// Compares typescript/modules/include and exclude with tsconfig.json's exclude, as TypeScript reads it: for each
// pattern, the files TypeScript's parseJsonConfigFileContent leaves out of include ["**/*.ts"] in a fixture tree must
// be the files that pattern leaves out as an exclude, and the files it keeps as an include. Exits 1 on a difference.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'

const [executable] = process.argv.slice(2)
if (!executable) {
  console.error('usage: node test/native/compare_patterns.mjs <typescript-native-tests>')
  process.exit(2)
}
const ts = createRequire(import.meta.url)('typescript')

// A package's layout: its source beside its tests, configs, fixtures and scripts.
const FILES = [
  'cast.test.ts',
  'main.ts',
  'addons/pkg/src/cast.ts',
  'addons/pkg/src/cast.test.ts',
  'addons/pkg/src/deep/more/y.test.ts',
  'addons/pkg/src/__fixtures__/x.ts',
  'addons/pkg/src/__fixtures__/nested/z.ts',
  'addons/pkg/vitest.config.ts',
  'addons/pkg/scripts/tool.ts',
  'addons/other/src/cast.ts',
]
// TypeScript is given each pattern without res://. Neither res:// alone nor an empty pattern is here: both name every
// file, where TypeScript's exclude "" names none (native_tests.cpp checks them).
const PATTERNS = [
  '*.test.ts',
  '**/*.test.ts',
  'res://**/*.test.ts',
  'addons/*/src/*.ts',
  'res://addons/pkg/src/*',
  '**/__fixtures__/**',
  '**/__fixtures__',
  '**/__fixtures__/',
  'res://addons/pkg/scripts/',
  'addons/pkg/scripts',
  'res://addons/pkg/**',
  'addons/**/cast.ts',
  '*.ts',
  'res://*.ts',
  '**/*.config.ts',
  'addons/pkg/src/deep/',
  'addons',
  'res://addons/*/src/',
  'addons/pkg/src/c?st.ts',
]

const root = mkdtempSync(join(tmpdir(), 'compare-patterns-'))
const differences = []
try {
  for (const file of FILES) {
    mkdirSync(join(root, dirname(file)), { recursive: true })
    writeFileSync(join(root, file), '')
  }
  const paths = FILES.map(file => `res://${file}`)
  for (const pattern of PATTERNS) {
    const config = { include: ['**/*.ts'], exclude: [pattern.replace(/^res:\/\//, '')], compilerOptions: { noEmit: true } }
    const kept = new Set(ts.parseJsonConfigFileContent(config, ts.sys, root).fileNames.map(name => `res://${relative(root, name)}`))
    const leftOut = paths.filter(path => !kept.has(path))
    for (const setting of ['exclude', 'include']) {
      const answered = spawnSync(executable, ['module-exclusion', setting, pattern], { input: paths.join('\n') + '\n', encoding: 'utf8' })
      if (answered.status !== 0) {
        differences.push(`${setting} "${pattern}": ${executable} exited ${answered.status}: ${answered.stderr}`)
        continue
      }
      const answers = new Map(answered.stdout.trimEnd().split('\n').map(line => {
        const [path, ...exclusion] = line.split('\t')
        return [path, exclusion.join('\t')]
      }))
      const expected = path => {
        if (setting === 'include') return leftOut.includes(path) ? 'script' : 'include'
        return leftOut.includes(path) ? `exclude\t${pattern}` : 'script'
      }
      for (const path of paths)
        if (answers.get(path) !== expected(path)) differences.push(`${setting} "${pattern}", ${path}: TypeScript ${JSON.stringify(expected(path))}, the matcher ${JSON.stringify(answers.get(path))}`)
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log(`typescript ${ts.version}: ${PATTERNS.length} patterns over ${FILES.length} files, as include and as exclude: ${differences.length} differences`)
for (const line of differences) console.log(`  ${line}`)
process.exit(differences.length === 0 ? 0 : 1)
