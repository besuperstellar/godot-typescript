// CLI entrypoint bundled into addons/typescript/checks/godot-export.mjs:
//   node addons/typescript/checks/godot-export.mjs <godot> --headless --path . --export-release "macOS" <file>
// Games rely on its arguments and exit codes: 1 when Godot's log reports an omitted extension, 2
// with no command, or the command's exit status (126/127 from sh when unrunnable, 128 + signal when
// killed; docs/contributing.md, "What games rely on").
// Separate from godot-export.ts because import.meta.main is undefined before Node 24.2.
import { type ChildProcess, spawn } from 'node:child_process'
import { constants } from 'node:os'
import { basename } from 'node:path'
import type { Readable } from 'node:stream'
import {
  LOAD_EXPLANATION,
  typescriptLoadFailure,
  typescriptWebFailure,
  WEB_EXPLANATION,
} from './godot-export.ts'

function forwardLines(stream: Readable, echo: (line: string) => void): Promise<void> {
  stream.setEncoding('utf8')
  let pending = ''
  return new Promise((resolve, reject) => {
    stream.on('data', (chunk: string) => {
      pending += chunk
      let end = pending.indexOf('\n')
      while (end !== -1) {
        echo(pending.slice(0, end + 1))
        pending = pending.slice(end + 1)
        end = pending.indexOf('\n')
      }
    })
    stream.on('end', () => {
      if (pending !== '') echo(pending)
      resolve()
    })
    stream.on('error', reject)
  })
}

function exitStatus(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code, signal) => {
      resolve(code ?? 128 + (signal === null ? 0 : constants.signals[signal]))
    })
  })
}

async function guardExport(argv: string[]): Promise<number> {
  const name = basename(process.argv[1] ?? 'godot-export-command.ts')
  const [command, ...args] = argv
  if (command === undefined) {
    console.error(`usage: ${name} <godot export command...>`)
    return 2
  }
  const failures: { load: string | null; web: string | null } = { load: null, web: null }
  const echo = (line: string): void => {
    process.stdout.write(line)
    failures.load ??= typescriptLoadFailure([line])
    failures.web ??= typescriptWebFailure([line])
  }
  // Separate stdout and stderr pipes lose ordering between Godot's normal output and its errors;
  // sh merges both into one pipe before exec'ing the command.
  const child = spawn('/bin/sh', ['-c', 'exec "$@" 2>&1', 'sh', command, ...args], {
    stdio: ['inherit', 'pipe', 'inherit'],
  })
  let status: number
  try {
    ;[status] = await Promise.all([exitStatus(child), forwardLines(child.stdout, echo)])
  } catch (error) {
    console.error(
      `${name}: can't run ${command}: ${error instanceof Error ? error.message : error}`,
    )
    return 1
  }
  if (failures.load !== null) {
    console.error(`${name}: ${LOAD_EXPLANATION}\n  Godot said: ${failures.load.trim()}`)
    return 1
  }
  if (failures.web !== null) {
    console.error(`${name}: ${WEB_EXPLANATION}\n  Godot said: ${failures.web.trim()}`)
    return 1
  }
  return status
}

process.exitCode = await guardExport(process.argv.slice(2))
