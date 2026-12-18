import { type GodotExit, suiteProblems } from '../websocket/run-websocket.ts'

export const SCENE = 'res://native-bridge-suite.tscn'
export const PEER_EXTENSION = 'res://addons/native_bridge_peer/native_bridge_peer.gdextension'
const TYPESCRIPT_EXTENSION = 'res://addons/typescript/typescript.gdextension'

// Expected --verbose trace patterns from src/v8/shared_memory_bridge.cpp; every pattern must appear.
const TRACES: Readonly<Record<string, RegExp>> = {
  'a region created': /^TypeScript: shared region \d+ 'bridge-stream' created, 328192 bytes$/,
  'a region mapped':
    /^TypeScript: worker \d+ mapped shared region \d+ 'bridge-stream', 328192 bytes$/,
  "a region its worker's close() unmapped":
    /^TypeScript: worker \d+ unmapped shared region \d+ 'bridge-stream'$/,
  'a region closed': /^TypeScript: shared region \d+ 'bridge-stream' closed$/,
  'a region closed while a worker maps it':
    /^TypeScript: shared region \d+ 'bridge-closing' closed, its memory kept while 1 worker maps it$/,
  "a region its worker's terminate() unmapped":
    /^TypeScript: worker \d+ unmapped shared region \d+ 'bridge-storm', with its worker$/,
}

// Lists native_bridge_peer before TypeScript in .godot/extension_list.cfg so Godot initializes the
// peer first (verifying that the bridge is not yet published during the peer's SCENE init).
export function extensionList(): string {
  return `${PEER_EXTENSION}\n${TYPESCRIPT_EXTENSION}\n`
}

// The peer's .gdextension, loading the library at `library`, an absolute path.
export function peerExtension(library: string): string {
  return [
    '[configuration]',
    '',
    'entry_symbol = "native_bridge_peer_library_init"',
    'compatibility_minimum = "4.7"',
    'reloadable = false',
    '',
    '[libraries]',
    '',
    `macos = ${JSON.stringify(library)}`,
    `linux.x86_64 = ${JSON.stringify(library)}`,
    '',
  ].join('\n')
}

export function runProblems(lines: readonly string[], exit: GodotExit): string[] {
  return suiteProblems(lines, exit, TRACES)
}
