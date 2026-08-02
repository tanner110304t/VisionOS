// Registers this development build with Windows so it can show notifications.
//
// Windows will not deliver a toast to an application it cannot name. It resolves
// the name through an AppUserModelID, which has to be carried by a Start Menu
// shortcut — something an installer creates and an unpackaged `electron-vite dev`
// run has no opportunity to. Without it `show()` succeeds and nothing appears,
// which is a genuinely miserable failure to debug because there is no error
// anywhere.
//
// This creates that shortcut, once, and does nothing else. It is a separate
// command rather than part of `dev` because writing to a user's Start Menu is
// not something a build step should do behind their back.
//
// Windows only. Elsewhere it exits cleanly, because elsewhere it is unnecessary.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildShortcutScript } from './lib/shortcutScript.mjs';

const APP_ID = 'com.visionworkload.desktop';
const SHORTCUT_NAME = 'Vision Workload (development)';

const projectRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const electronExe = join(projectRoot, 'node_modules', 'electron', 'dist', 'electron.exe');

if (process.platform !== 'win32') {
  console.log('Not Windows — no notification setup is needed on this platform.');
  process.exit(0);
}

if (!existsSync(electronExe)) {
  console.error(`Could not find the Electron executable at:\n  ${electronExe}`);
  console.error('Run "npm ci" first, then try again.');
  process.exit(1);
}

const script = buildShortcutScript({
  electronExe,
  projectRoot,
  appId: APP_ID,
  shortcutName: SHORTCUT_NAME,
});

const child = spawn(
  'powershell.exe',
  ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);

let stdout = '';
let stderr = '';
child.stdout.on('data', (chunk) => (stdout += String(chunk)));
child.stderr.on('data', (chunk) => (stderr += String(chunk)));

child.on('close', (code) => {
  if (code !== 0) {
    console.error('Could not register the Start Menu shortcut.');
    console.error(stderr.trim() || `PowerShell exited with code ${String(code)}.`);
    console.error('');
    console.error('Notifications will not appear until this succeeds.');
    process.exit(1);
  }

  const lines = stdout.trim().split(/\r?\n/);
  const linkPath = lines.pop() ?? '(unknown path)';
  // The script verifies the identity by reading it back and throws if it does
  // not match, so reaching here means it is genuinely set.
  console.log('Registered a Start Menu shortcut so Windows can identify this build:');
  console.log(`  ${linkPath}`);
  console.log(`  AppUserModelID: ${APP_ID} (verified)`);

  console.log('');
  console.log('Next steps, and the order matters:');
  console.log('  1. FULLY QUIT the application first — use Quit in the tray menu.');
  console.log('     Closing the window only hides it; the process keeps running, and it');
  console.log('     keeps whatever identity Windows resolved for it when it started.');
  console.log('     Confirm nothing is left:  Get-Process electron');
  console.log('  2. Start it again (npm run dev).');
  console.log('  3. Windows resolves an unpackaged app’s identity through this shortcut,');
  console.log('     and the shell can take a little while to notice a new one. If the');
  console.log('     first attempt shows nothing, quit and start once more before');
  console.log('     concluding anything.');
  console.log('  4. If toasts still do not appear, check Settings › System › Notifications');
  console.log('     and confirm Do not disturb / Focus assist is off.');
  console.log('');
  console.log('Remove the shortcut at any time; nothing else on the system was changed.');
});
