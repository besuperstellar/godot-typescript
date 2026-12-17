import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { adbDeviceArguments, deviceTargetFromArgument, findAdb } from './adb.ts'

describe('adbDeviceArguments', () => {
  it('addresses each kind of device its own way', () => {
    expect(adbDeviceArguments({ kind: 'usb' })).toEqual(['-d'])
    expect(adbDeviceArguments({ kind: 'emulator' })).toEqual(['-e'])
    expect(adbDeviceArguments({ kind: 'serial', serial: 'R52X' })).toEqual(['-s', 'R52X'])
  })
})

describe('deviceTargetFromArgument', () => {
  it('reads usb, the emulator, or a serial number', () => {
    expect(deviceTargetFromArgument('usb')).toEqual({ kind: 'usb' })
    expect(deviceTargetFromArgument('emulator')).toEqual({ kind: 'emulator' })
    expect(deviceTargetFromArgument('emulator-5554')).toEqual({
      kind: 'serial',
      serial: 'emulator-5554',
    })
  })
})

describe('findAdb', () => {
  let folder = ''
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'adb-test-'))
  })
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true })
  })

  it("takes the adb on PATH, else the SDK's platform-tools/adb", async () => {
    const sdk = join(folder, 'sdk')
    const bin = join(folder, 'bin')
    await mkdir(bin)
    expect(await findAdb({ PATH: bin }, sdk)).toBe(join(sdk, 'platform-tools', 'adb'))
    await writeFile(join(bin, 'adb'), '#!/bin/sh\n')
    await chmod(join(bin, 'adb'), 0o755)
    expect(await findAdb({ PATH: `/nonexistent:${bin}` }, sdk)).toBe(join(bin, 'adb'))
  })
})
