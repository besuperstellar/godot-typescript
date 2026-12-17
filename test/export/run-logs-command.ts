// Separate from run-logs.ts because import.meta.main is undefined before Node 24.2.
import { readFile } from 'node:fs/promises'
import {
  editorExitProblems,
  helloProblems,
  readExpectedEvents,
  splitLines,
  tsPluginProblems,
} from './run-logs.ts'

const USAGE = 'usage: run-logs-command.ts check-hello|check-editor-exit|check-ts-plugin <log>'

async function checkLog(argv: string[]): Promise<number> {
  const [command, log, ...extra] = argv
  if (log === undefined || extra.length > 0) {
    console.error(USAGE)
    return 2
  }
  let problems: string[]
  let passed: string
  const lines = () => readFile(log, 'utf8').then(splitLines)
  switch (command) {
    case 'check-hello':
      problems = helloProblems(await lines(), await readExpectedEvents())
      passed = 'run-logs: the hello game passed, its events as expected'
      break
    case 'check-editor-exit':
      problems = editorExitProblems(await lines())
      passed = 'run-logs: the editor exited cleanly'
      break
    case 'check-ts-plugin': {
      const read = await lines()
      problems = [...editorExitProblems(read), ...tsPluginProblems(read)]
      passed =
        "run-logs: the TypeScript plugin's lines are all there, and the editor exited cleanly"
      break
    }
    default:
      console.error(USAGE)
      return 2
  }
  for (const problem of problems) console.error(`run-logs: ${problem}`)
  if (problems.length === 0) console.log(passed)
  return problems.length === 0 ? 0 : 1
}

process.exitCode = await checkLog(process.argv.slice(2))
