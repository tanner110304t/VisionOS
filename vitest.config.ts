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
    // Every unit test targets pure domain logic or Node-side infrastructure.
    // No DOM environment is pulled in on purpose: rendering static text is not a test.
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    restoreMocks: true,
  },
});
