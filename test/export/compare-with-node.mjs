// node export/compare-with-node.mjs <amaro package> <test/src> <exported src>
// Compares each .ts an export holds with the pinned amaro package's own transformSync of the source in strip-only mode,
// run by this Node: the bytes Node's module.stripTypeScriptTypes gives when it bundles the same amaro. Exits 1 on a
// difference. Its second line, which never fails, says whether this Node bundles the pinned amaro.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative } from 'node:path'

const [packageFolder, sourceFolder, exportedFolder] = process.argv.slice(2)
if (!packageFolder || !sourceFolder || !exportedFolder) {
  console.error('usage: node export/compare-with-node.mjs <amaro package> <test/src> <exported src>')
  process.exit(2)
}
const amaro = createRequire(import.meta.url)(join(packageFolder, 'dist/index.js'))
const version = JSON.parse(readFileSync(join(packageFolder, 'package.json'), 'utf8')).version

// test/src/excluded/ holds only files typescript/modules/exclude leaves out, which no export holds.
const sources = readdirSync(sourceFolder, { recursive: true })
  .map(String)
  .filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts') && !name.startsWith('excluded/'))
  .sort()
const different = []
for (const name of sources) {
  const exported = join(exportedFolder, name)
  const expected = amaro.transformSync(readFileSync(join(sourceFolder, name), 'utf8'), { mode: 'strip-only' }).code
  if (!existsSync(exported)) different.push(`${name}: the export holds no ${relative(exportedFolder, exported)}`)
  else if (readFileSync(exported, 'utf8') !== expected) different.push(`${name}: the export's copy differs`)
}
console.log(`amaro ${version}: ${sources.length - different.length}/${sources.length} identical`)
for (const line of different) console.log(`  ${line}`)
const bundled = process.versions.amaro
console.log(
  bundled === version
    ? `Node ${process.versions.node} bundles amaro ${bundled}, the pinned version`
    : `Node ${process.versions.node} bundles amaro ${bundled ?? '(none)'}, not the pinned ${version}: see docs/contributing.md, "Upgrading a pin"`,
)
process.exit(different.length === 0 ? 0 : 1)
