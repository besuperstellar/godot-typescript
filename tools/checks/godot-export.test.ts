import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { typescriptLoadFailure, typescriptWebFailure } from './godot-export.ts'

const GODOT_LINE =
  "ERROR: Error loading extension: 'res://addons/typescript/typescript.gdextension'."
const WEB_REFUSAL =
  'ERROR: typescript web export: the web build of the extension is single-threaded: ' +
  'turn Thread Support off'
const WASM_WARNING =
  'WARNING: GDExtension: No "wasm32" library found for GDExtension: res://typescript.gdextension. ' +
  'Possible feature flags for your platform: web, wasm32, nothreads'
const OTHER_LINE = "ERROR: Error loading extension: 'res://addons/other/other.gdextension'."
const COMMAND = join(import.meta.dirname, 'godot-export-command.ts')

describe('typescriptLoadFailure', () => {
  it("finds Godot's line", () => {
    const lines = [
      'Godot Engine v4.7.2.stable.official',
      "  Can't open dynamic library: libtypescript.linux.x64.so",
      GODOT_LINE,
      'savepack: begin',
    ]
    expect(typescriptLoadFailure(lines)).toBe(GODOT_LINE)
  })

  it("ignores another extension's line", () => {
    expect(typescriptLoadFailure([OTHER_LINE])).toBeNull()
  })

  it('passes a clean log', () => {
    expect(
      typescriptLoadFailure(['Godot Engine v4.7.2.stable.official', 'savepack: end']),
    ).toBeNull()
  })
})

describe('typescriptWebFailure', () => {
  it('finds the web refusal and the missing wasm32 library', () => {
    expect(typescriptWebFailure(['savepack: begin', WEB_REFUSAL])).toBe(WEB_REFUSAL)
    expect(typescriptWebFailure([WASM_WARNING])).toBe(WASM_WARNING)
    expect(
      typescriptWebFailure(['Godot Engine v4.7.2.stable.official', 'savepack: end']),
    ).toBeNull()
  })
})

describe('godot-export-command.ts', () => {
  function guard(script: string): { status: number | null; output: string } {
    const run = spawnSync(process.execPath, [COMMAND, process.execPath, '-e', script], {
      encoding: 'utf8',
    })
    return { status: run.status, output: run.stdout + run.stderr }
  }

  it('fails an export Godot passed', () => {
    const load = guard(`console.log(${JSON.stringify(GODOT_LINE)})`)
    expect(load.status).toBe(1)
    expect(load.output).toContain('addons/typescript/bin')
    expect(load.output).toContain(`Godot said: ${GODOT_LINE}`)
    const web = guard(`console.error(${JSON.stringify(WEB_REFUSAL)})`)
    expect(web.status).toBe(1)
    expect(web.output).toContain('left the TypeScript script language out')
  })

  it("exits with the command's own exit code, echoing its output", () => {
    expect(guard('process.exit(3)').status).toBe(3)
    expect(guard("console.log('done')")).toEqual({ status: 0, output: 'done\n' })
    expect(guard("process.stdout.write('no newline')")).toEqual({
      status: 0,
      output: 'no newline',
    })
  })

  it("echoes the command's standard error on standard output, in the order it was written", () => {
    const run = spawnSync(process.execPath, [COMMAND, 'sh', '-c', 'echo a; echo b >&2; echo c'], {
      encoding: 'utf8',
    })
    expect(run).toMatchObject({ status: 0, stdout: 'a\nb\nc\n', stderr: '' })
  })

  it('exits 2 given no command', () => {
    const run = spawnSync(process.execPath, [COMMAND], { encoding: 'utf8' })
    expect(run.status).toBe(2)
    expect(run.stderr).toBe('usage: godot-export-command.ts <godot export command...>\n')
  })
})
