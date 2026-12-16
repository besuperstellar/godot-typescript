// Separate from compare-exports.ts because import.meta.main is undefined before Node 24.2.
import { basename } from 'node:path'
import { comparisonProblems, TOLERANCE } from './compare-exports.ts'

async function compareExports(folders: string[]): Promise<number> {
  if (folders.length < 2) {
    console.error(
      `usage: ${basename(process.argv[1] ?? 'compare-exports-command.ts')} <folder> <folder>...`,
    )
    return 2
  }
  const problems = await comparisonProblems(folders)
  for (const problem of problems) console.error(`compare-exports: ${problem}`)
  if (problems.length === 0) {
    console.log(
      `compare-exports: every shot equal within ${TOLERANCE} across ${folders.length} folders`,
    )
  }
  return problems.length === 0 ? 0 : 1
}

process.exitCode = await compareExports(process.argv.slice(2))
