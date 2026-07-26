/**
 * Places the face-landmark assets where the renderer can load them locally.
 *
 * Two kinds of asset are needed and neither may be fetched at runtime:
 *
 * 1. The MediaPipe WASM runtime, which ships inside `@mediapipe/tasks-vision`
 *    and is copied out of `node_modules` so Vite serves it as a static asset.
 * 2. The face-landmark model, which is not on npm. It is downloaded once here
 *    and cached in the repository's ignored asset folder.
 *
 * Both land in the renderer's `public/` directory, so they are served from the
 * application's own origin in development and emitted into the build output for
 * production. Nothing reaches the network while the application is running.
 *
 * Run with `npm run setup:vision`.
 */
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = join(ROOT, 'src', 'renderer', 'public', 'vision');
const WASM_SOURCE = join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const WASM_TARGET = join(PUBLIC_DIR, 'wasm');
const MODEL_TARGET = join(PUBLIC_DIR, 'models', 'face_landmarker.task');

/**
 * Pinned to a specific published revision rather than `latest`, so the model
 * cannot change underneath the detector thresholds without a deliberate edit.
 */
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function copyWasmRuntime() {
  if (!(await exists(WASM_SOURCE))) {
    throw new Error(
      'The MediaPipe WASM runtime was not found. Run `npm install` before this script.',
    );
  }
  await mkdir(WASM_TARGET, { recursive: true });
  await cp(WASM_SOURCE, WASM_TARGET, { recursive: true });
  console.log(`copied WASM runtime -> ${WASM_TARGET}`);
}

async function downloadModel() {
  if (await exists(MODEL_TARGET)) {
    const contents = await readFile(MODEL_TARGET);
    const digest = createHash('sha256').update(contents).digest('hex').slice(0, 16);
    console.log(
      `model already present (${(contents.length / 1024 / 1024).toFixed(2)} MB, sha256:${digest})`,
    );
    return;
  }

  await mkdir(dirname(MODEL_TARGET), { recursive: true });
  console.log(`downloading model from ${MODEL_URL}`);

  const response = await fetch(MODEL_URL);
  if (!response.ok) {
    throw new Error(`Model download failed with HTTP ${String(response.status)}.`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  await writeFile(MODEL_TARGET, bytes);

  const digest = createHash('sha256').update(bytes).digest('hex');
  console.log(`wrote ${MODEL_TARGET} (${(bytes.length / 1024 / 1024).toFixed(2)} MB)`);
  console.log(`sha256: ${digest}`);
}

await copyWasmRuntime();
await downloadModel();
console.log('vision assets ready');
