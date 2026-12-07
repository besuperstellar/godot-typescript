import { createHash } from 'node:crypto'

// The sources that decide which scripts a .ts imports (TypeScriptLoader::_get_dependencies). CMakeLists.txt's
// generator command depends on the same files, so a change to one makes a new hash.
export const DEPENDENCY_SOURCES = ['src/shared/import_scanner.cpp', 'src/shared/script_files.cpp', 'src/shared/module_patterns.cpp'] as const

// dependency_sources.gen.cpp, generated: the hash of DEPENDENCY_SOURCES. The editor plugin keeps it in
// res://.godot/typescript/dependency-scan.json, and asks Godot for every .ts's dependencies again when it differs.
export function dependencySourcesSource(texts: ReadonlyMap<string, string>): string {
  const hash = createHash('sha256')
  for (const [path, text] of texts) hash.update(`${path}\0${text}\0`)
  const digest = hash.digest('hex').slice(0, 16)
  return `namespace jsb {\nextern const char* dependency_sources_hash;\nconst char* dependency_sources_hash = "${digest}";\n}\n`
}
