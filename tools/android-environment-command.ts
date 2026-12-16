// Separate from android-environment.ts because import.meta.main is undefined before Node 24.2.
import { basename } from 'node:path'
import {
  ANDROID_VARIABLES,
  existingFolders,
  isAndroidVariable,
  unusableFolderVariables,
} from './android-environment.ts'

async function checkVariables(argv: string[]): Promise<number> {
  const name = basename(process.argv[1] ?? 'android-environment-command.ts')
  const [command, ...variables] = argv
  const names = variables.filter(isAndroidVariable)
  if (command !== 'check' || names.length === 0 || names.length < variables.length) {
    console.error(
      `usage: ${name} check <variable>...\n  <variable>: any of ${ANDROID_VARIABLES.join(', ')}`,
    )
    return 2
  }
  const problems = unusableFolderVariables(
    names,
    process.env,
    await existingFolders(names, process.env),
  )
  for (const problem of problems) console.error(problem)
  return problems.length === 0 ? 0 : 1
}

process.exitCode = await checkVariables(process.argv.slice(2))
