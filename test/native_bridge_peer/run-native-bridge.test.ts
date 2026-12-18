import { describe, expect, it } from 'vitest'
import { extensionList, PEER_EXTENSION, peerExtension, runProblems } from './run-native-bridge.ts'

const TRACED = [
  "TypeScript: shared region 1 'bridge-stream' created, 328192 bytes",
  "TypeScript: worker 1 mapped shared region 1 'bridge-stream', 328192 bytes",
  "TypeScript: worker 1 unmapped shared region 1 'bridge-stream'",
  "TypeScript: shared region 1 'bridge-stream' closed",
  "TypeScript: shared region 2 'bridge-closing' closed, its memory kept while 1 worker maps it",
  "TypeScript: worker 3 unmapped shared region 3 'bridge-storm', with its worker",
]
const PASSED = [
  ...TRACED,
  '[expected error] create_shared_region with an empty name: the ERROR that follows is intended',
  "ERROR: TypeScript: create_shared_region('', 64): the name is empty",
  '[typescript-test] end passed=30 failed=0',
]

describe('extensionList', () => {
  it('lists the peer before TypeScript, so Godot initializes the peer first', () => {
    expect(extensionList().split('\n')).toEqual([
      PEER_EXTENSION,
      'res://addons/typescript/typescript.gdextension',
      '',
    ])
  })
})

describe('peerExtension', () => {
  it('names the entry symbol and the library for macOS and Linux', () => {
    const text = peerExtension('/build/libnative_bridge_peer.dylib')
    expect(text).toContain('entry_symbol = "native_bridge_peer_library_init"')
    expect(text).toContain('macos = "/build/libnative_bridge_peer.dylib"')
    expect(text).toContain('linux.x86_64 = "/build/libnative_bridge_peer.dylib"')
  })
})

describe('runProblems', () => {
  it('finds none in a run that ended passing, its ERROR announced', () => {
    expect(runProblems(PASSED, { kind: 'code', code: 0 })).toEqual([])
  })

  it('finds a failed check and a crash', () => {
    const failed = PASSED.map(line => line.replace('failed=0', 'failed=1'))
    expect(runProblems(failed, { kind: 'signal', signal: 'SIGSEGV' })).toEqual([
      'Godot was killed by SIGSEGV',
      'the suite failed 1 checks',
    ])
  })

  it('finds each --verbose trace missing', () => {
    const untraced = PASSED.filter(line => !line.includes('memory kept'))
    expect(runProblems(untraced, { kind: 'code', code: 0 })).toEqual([
      'no --verbose trace of a region closed while a worker maps it',
    ])
  })
})
