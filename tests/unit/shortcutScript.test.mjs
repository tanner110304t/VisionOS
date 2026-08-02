import { describe, expect, it } from 'vitest';
import { buildShortcutScript } from '../../scripts/lib/shortcutScript.mjs';

/**
 * The generated PowerShell, asserted without a Windows machine.
 *
 * The regression this exists for is specific and embarrassing: the first
 * version created the shortcut, declared the COM interop needed to attach the
 * AppUserModelID, and then never called it. It reported success and produced a
 * shortcut with no identity — which is the only reason the shortcut exists.
 * Notifications would have stayed silent while the setup step claimed to have
 * fixed them.
 *
 * What these can prove: the script sets the identity, commits it, saves the
 * link, and verifies the result. What they cannot prove: that Windows accepts
 * it. That is a physical test.
 */

const options = {
  electronExe: 'C:\\Users\\dev\\proj\\node_modules\\electron\\dist\\electron.exe',
  projectRoot: 'C:\\Users\\dev\\proj',
  appId: 'com.visionworkload.desktop',
  shortcutName: 'Vision Workload (development)',
};

const script = buildShortcutScript(options);

describe('the identity is actually written', () => {
  it('calls the writer rather than only declaring it', () => {
    expect(script).toMatch(/\[AumidWriter\]::Write\(/);
  });

  it('targets the AppUserModel property key', () => {
    // PKEY_AppUserModel_ID: {9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}, pid 5.
    expect(script).toContain('9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3');
    expect(script).toMatch(/key\.pid\s*=\s*5/);
  });

  it('commits the property store and saves the link', () => {
    expect(script).toMatch(/store\.Commit\(\)/);
    expect(script).toMatch(/IPersistFile\)link\)\.Save\(/);
  });

  it('carries the requested identity', () => {
    expect(script).toContain(options.appId);
  });
});

describe('the result is verified, not assumed', () => {
  it('reads the identity back after writing it', () => {
    expect(script).toMatch(/\[AumidWriter\]::Read\(/);
  });

  it('fails loudly when the identity does not match', () => {
    expect(script).toMatch(/if \(\$written -ne/);
    expect(script).toContain('throw');
  });

  it('stops on the first error rather than continuing', () => {
    expect(script).toContain("$ErrorActionPreference = 'Stop'");
  });
});

describe('the shortcut points at the right thing', () => {
  it('targets the Electron executable', () => {
    expect(script).toContain(options.electronExe);
  });

  it('passes the project root as the launch argument', () => {
    expect(script).toContain(options.projectRoot);
  });

  it('writes into the per-user Programs folder, needing no elevation', () => {
    expect(script).toContain("[Environment]::GetFolderPath('Programs')");
  });

  it('uses a fixed file name, so re-running replaces only its own shortcut', () => {
    expect(script).toContain(options.shortcutName);
  });
});

describe('quoting', () => {
  it('escapes single quotes so a path cannot end the literal', () => {
    const risky = buildShortcutScript({
      ...options,
      projectRoot: "C:\\Users\\o'brien\\proj",
    });
    expect(risky).toContain("C:\\Users\\o''brien\\proj");
  });

  it('is deterministic for the same inputs', () => {
    expect(buildShortcutScript(options)).toBe(script);
  });
});
