import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

const alias = {
  '@shared': resolve('src/shared'),
  '@core': resolve('src/core'),
  '@infrastructure': resolve('src/infrastructure'),
  '@renderer': resolve('src/renderer'),
};

/**
 * The renderer never loads remote content, so production runs a `default-src 'none'`
 * policy. The Vite dev server needs inline module scripts and a websocket for HMR,
 * so development gets a deliberately narrower relaxation rather than a blanket
 * `unsafe-eval`. `style-src` allows inline styles because React writes `style`
 * attributes for the load meters.
 */
const productionCsp = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const developmentCsp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self' ws://localhost:* http://localhost:*",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

function contentSecurityPolicyPlugin(): Plugin {
  return {
    name: 'vision-workload-csp',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        const policy = ctx.server ? developmentCsp : productionCsp;
        return html.replace('__CSP_POLICY__', policy);
      },
    },
  };
}

export default defineConfig({
  main: {
    resolve: { alias },
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { main: resolve('src/main/main.ts') },
      },
    },
  },
  preload: {
    resolve: { alias },
    build: {
      // A sandboxed preload cannot use ESM or resolve bare imports at runtime, so it
      // is emitted as a single self-contained CommonJS file with no external deps.
      rollupOptions: {
        input: { preload: resolve('src/preload/preload.ts') },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    root: resolve('src/renderer'),
    resolve: { alias },
    plugins: [react(), contentSecurityPolicyPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve('src/renderer/index.html') },
      },
    },
  },
});
