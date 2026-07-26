import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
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
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    restoreMocks: true,
  },
});
