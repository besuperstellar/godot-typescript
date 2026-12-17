// Separate from run-export.ts because import.meta.main is undefined before Node 24.2.
import { parseArgs } from 'node:util'
import { ToolFailure } from '../../tools/tool-failure.ts'
import { isTarget, runTargets, TARGETS, type Target } from './run-export.ts'

const USAGE = `usage: run-export-command.ts [-h] --target {${TARGETS.join(',')}} [--target …]`

type CommandLine =
  { kind: 'help' } | { kind: 'run'; targets: Target[] } | { kind: 'wrong'; problem: string }

function readCommandLine(argv: string[]): CommandLine {
  let values: { help?: boolean; target?: string[] }
  try {
    ;({ values } = parseArgs({
      args: argv,
      options: {
        help: { type: 'boolean', short: 'h' },
        target: { type: 'string', multiple: true },
      },
      strict: true,
    }))
  } catch (error) {
    return { kind: 'wrong', problem: error instanceof Error ? error.message : String(error) }
  }
  if (values.help === true) return { kind: 'help' }
  const names = values.target ?? []
  if (names.length === 0)
    return { kind: 'wrong', problem: 'the following arguments are required: --target' }
  const targets: Target[] = []
  for (const name of names) {
    if (!isTarget(name)) {
      return { kind: 'wrong', problem: `--target ${name}: choose from ${TARGETS.join(', ')}` }
    }
    if (!targets.includes(name)) targets.push(name)
  }
  return { kind: 'run', targets }
}

async function runExport(argv: string[]): Promise<number> {
  const commandLine = readCommandLine(argv)
  switch (commandLine.kind) {
    case 'help':
      console.log(
        `${USAGE}\n\nRuns the test project's suite and the hello game where a game runs, exported, and for ` +
          'android exports the APKs and checks them.',
      )
      return 0
    case 'wrong':
      console.error(`${USAGE}\nrun-export-command.ts: error: ${commandLine.problem}`)
      return 2
    case 'run':
      try {
        return await runTargets(commandLine.targets)
      } catch (error) {
        if (!(error instanceof ToolFailure)) throw error
        console.error(error.message)
        return 1
      }
  }
}

process.exitCode = await runExport(process.argv.slice(2))
