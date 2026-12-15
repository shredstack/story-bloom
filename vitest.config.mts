import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

/**
 * Scoped deliberately to the pure modules: lib/reading/*, lib/games/*,
 * lib/utils/*, lib/billing/*, lib/stories/*, lib/account/*, lib/auth/*,
 * lib/revenuecat/*, the pure helpers in lib/services/*, and the store and
 * billing scripts' __tests__ (scripts/**): tests must not touch the network
 * (inject fakes, as lib/account/fakeStorage.ts and the store-sync tests do).
 *
 * Those modules are pure — no React, no DOM, they take plain rect objects or
 * plain strings rather than elements — which is exactly what makes this a
 * node-environment runner with no jsdom, no setup file, and no
 * component-testing dependencies. Keep it that way: if one of them starts
 * needing the DOM, that is a sign the logic has leaked into a component.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'lib/reading/*.test.ts',
      'lib/games/*.test.ts',
      'lib/utils/*.test.ts',
      'lib/billing/*.test.ts',
      'lib/stories/*.test.ts',
      'lib/services/*.test.ts',
      'lib/account/*.test.ts',
      'lib/auth/*.test.ts',
      'lib/revenuecat/*.test.ts',
      'scripts/**/__tests__/*.test.ts',
    ],
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('.', import.meta.url)),
    },
  },
})
