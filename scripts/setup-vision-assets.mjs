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
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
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

/**
 * The digest of the exact model revision this detector's thresholds were
 * chosen against.
 *
 * Verification is not optional and applies to cached files as well as fresh
 * downloads: a model that silently changed underneath the thresholds would
 * change detection behaviour with no code change, and a tampered file is
 * exactly the supply-chain case a digest exists to catch. A mismatch fails the
 * setup rather than being reported and accepted.
 */
const MODEL_SHA256 = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff';
const MODEL_LICENSE = 'Apache-2.0 (Google MediaPipe face_landmarker, float16 rev 1)';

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

function digestOf(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * The single success marker, emitted by both the fresh-download and
 * already-cached paths.
 *
 * Previously only the cached path printed it, so a first-time setup succeeded
 * without ever showing the string the validation protocol tells the tester to
 * look for. One contract, one message, whichever path ran.
 */
const SUCCESS_MARKER = 'model verified';

function reportVerified(bytes, source) {
  console.log(`${SUCCESS_MARKER} (${(bytes.length / 1024 / 1024).toFixed(2)} MB, ${source})`);
  console.log(`  sha256:  ${MODEL_SHA256}`);
  console.log(`  license: ${MODEL_LICENSE}`);
}

async function downloadModel() {
  // A cached file is verified too. Trusting it because it is already on disk
  // would defeat the point: that is exactly where a wrong or tampered model
  // would be sitting.
  if (await exists(MODEL_TARGET)) {
    const contents = await readFile(MODEL_TARGET);
    const digest = digestOf(contents);
    if (digest === MODEL_SHA256) {
      reportVerified(contents, 'cached');
      return;
    }
    // Quarantined rather than deleted, so the unexpected bytes can be examined.
    const quarantine = `${MODEL_TARGET}.unexpected`;
    await rename(MODEL_TARGET, quarantine);
    throw new Error(
      `The cached model does not match the expected digest.\n` +
        `  expected ${MODEL_SHA256}\n  actual   ${digest}\n` +
        `  moved to ${quarantine}\n` +
        `Re-run this script to download a fresh copy.`,
    );
  }

  await mkdir(dirname(MODEL_TARGET), { recursive: true });
  console.log(`downloading model from ${MODEL_URL}`);

  const response = await fetch(MODEL_URL);
  if (!response.ok) {
    throw new Error(`Model download failed with HTTP ${String(response.status)}.`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = digestOf(bytes);

  if (digest !== MODEL_SHA256) {
    // Nothing is published. A substituted or corrupted download must not leave
    // a usable-looking file behind.
    throw new Error(
      `Downloaded model failed verification and was discarded.\n` +
        `  expected ${MODEL_SHA256}\n  actual   ${digest}`,
    );
  }

  // Written under a temporary name and renamed, so an interrupted write is
  // never visible as the real model.
  const temporary = `${MODEL_TARGET}.${String(process.pid)}.tmp`;
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, MODEL_TARGET);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }

  reportVerified(bytes, 'downloaded');
}

await copyWasmRuntime();
await downloadModel();
console.log('vision assets ready');
