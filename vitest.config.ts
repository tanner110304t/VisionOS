import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@main': resolve('src/main'),
      '@core': resolve('src/core'),
      '@infrastructure': resolve('src/infrastructure'),
      '@renderer': resolve('src/renderer'),
    },
  },
  test: {
    // Domain and infrastructure tests run in Node. The few renderer tests that
    // need a DOM opt in per file with `@vitest-environment jsdom`, so a browser
    // environment is never paid for by the suites that do not need one.
    environment: 'node',
    // `.mjs` is included for the handful of tests that exercise the standalone
    // Node setup scripts. Those scripts are plain ESM by necessity — they run
    // under `node` with no build step — so their tests are too, rather than
    // pulling `scripts/` into the TypeScript project just to be able to test it.
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx', 'tests/**/*.test.mjs'],
    restoreMocks: true,
  },
});
