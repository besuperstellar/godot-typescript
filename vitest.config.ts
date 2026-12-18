import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: [
      'tools/**/*.test.ts',
      'test/export/**/*.test.ts',
      'test/android/**/*.test.ts',
      'test/websocket/**/*.test.ts',
      'test/native_bridge_peer/*.test.ts',
    ],
  },
})
