// Separate from export-presets.ts because import.meta.main is undefined before Node 24.2.
import { writeExportPresets } from './export-presets.ts'

async function writeCommand(argv: string[]): Promise<number> {
  if (argv.length !== 1 || argv[0] !== 'write') {
    console.error('usage: export-presets-command.ts write')
    return 2
  }
  await writeExportPresets()
  return 0
}

process.exitCode = await writeCommand(process.argv.slice(2))
