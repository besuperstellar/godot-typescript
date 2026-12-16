// Separate from run-on-android.ts because import.meta.main is undefined before Node 24.2.
import { constants } from 'node:os'
import { ToolFailure } from '../../tools/tool-failure.ts'
import { HELP, readCommandLine, runOnAndroid, USAGE } from './run-on-android.ts'

async function runCommand(argv: string[]): Promise<number> {
  const commandLine = readCommandLine(argv)
  switch (commandLine.kind) {
    case 'help':
      console.log(HELP)
      return 0
    case 'wrong':
      console.error(`${USAGE}\nrun-on-android-command.ts: error: ${commandLine.problem}`)
      return 2
    case 'export-only':
    case 'run':
      try {
        const ending = await runOnAndroid(commandLine)
        if (typeof ending === 'number') return ending
        // Listeners are detached now; re-raise the signal so parent processes observe signal termination.
        process.kill(process.pid, ending)
        return 128 + constants.signals[ending]
      } catch (error) {
        if (!(error instanceof ToolFailure)) throw error
        console.error(error.message)
        return 1
      }
    default: {
      const _exhaustive: never = commandLine
      return _exhaustive
    }
  }
}

process.exitCode = await runCommand(process.argv.slice(2))
