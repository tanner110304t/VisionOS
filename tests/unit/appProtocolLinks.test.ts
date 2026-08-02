import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { isInsideAfterLinks } from '@main/security/appProtocolPath';

/**
 * Containment once the filesystem has its say.
 *
 * `resolveAppRequest` reasons about the request path as text, and text cannot
 * reveal that a file inside the asset root is a link to somewhere else. Every
 * lexical check passes and the bytes served are not the bytes named. These tests
 * use real links on the real filesystem, because the whole point is behaviour a
 * pure function cannot see.
 *
 * On Windows a directory symbolic link needs either Developer Mode or elevation,
 * so the directory cases fall back to a junction — the reparse point ordinary
 * users can create, and therefore the one that actually matters here. Where
 * neither can be created the test says so rather than passing quietly.
 */

// Built at module scope so the results are known before tests are collected,
// which is what lets an unavailable link kind become a visible skip rather than
// a test that quietly asserts nothing.
const base = await realpath(await mkdtemp(join(tmpdir(), 'vw-links-')));
const root = join(base, 'renderer');
const outside = join(base, 'secrets');

await mkdir(root, { recursive: true });
await mkdir(outside, { recursive: true });
await writeFile(join(root, 'index.html'), '<!doctype html>');
await writeFile(join(outside, 'id_rsa'), 'PRIVATE KEY');

async function tryLink(target: string, path: string, type: 'file' | 'junction'): Promise<boolean> {
  try {
    await symlink(target, path, type);
    return true;
  } catch {
    return false;
  }
}

// Creating a *file* symlink on Windows needs Developer Mode or elevation. A
// junction does not, which makes it the reparse point an ordinary attacker can
// actually plant — and therefore the case that must never be skipped silently.
const canLinkFiles = await tryLink(join(outside, 'id_rsa'), join(root, 'escape.png'), 'file');
const canLinkDirectories = await tryLink(outside, join(root, 'assets'), 'junction');

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('following links before deciding', () => {
  it('allows an ordinary file inside the root', async () => {
    expect(await isInsideAfterLinks(root, join(root, 'index.html'), realpath)).toBe(true);
  });

  it('allows the root itself', async () => {
    expect(await isInsideAfterLinks(root, root, realpath)).toBe(true);
  });

  it('can create at least one kind of link, or these tests prove nothing', () => {
    // Guards against the whole suite passing vacuously on a machine where no
    // link can be made. A skip is acceptable; a silent no-op is not.
    expect(canLinkFiles || canLinkDirectories).toBe(true);
  });

  it.skipIf(!canLinkFiles)('refuses a file that is a link pointing outside the root', async () => {
    // Lexically this path is `<root>/escape.png` and passes every text check.
    expect(await isInsideAfterLinks(root, join(root, 'escape.png'), realpath)).toBe(false);
  });

  it.skipIf(!canLinkDirectories)(
    'refuses a path reached through a junction or directory link',
    async () => {
      expect(await isInsideAfterLinks(root, join(root, 'assets', 'id_rsa'), realpath)).toBe(false);
    },
  );

  it('refuses a path outside the root even without any link', async () => {
    expect(await isInsideAfterLinks(root, join(outside, 'id_rsa'), realpath)).toBe(false);
  });

  it('refuses a sibling directory sharing the root prefix', async () => {
    // The failure the original `startsWith` check had, re-asserted after link
    // resolution: `renderer-evil` begins with `renderer`.
    expect(await isInsideAfterLinks(root, `${root}-evil/index.html`, realpath)).toBe(false);
  });
});

describe('failing closed', () => {
  it('refuses when the file does not exist', async () => {
    expect(await isInsideAfterLinks(root, join(root, 'missing.js'), realpath)).toBe(false);
  });

  it('refuses when the root cannot be resolved', async () => {
    expect(await isInsideAfterLinks(join(root, 'nope'), join(root, 'index.html'), realpath)).toBe(
      false,
    );
  });

  it('refuses when resolution throws for any other reason', async () => {
    const failing = (): Promise<string> => Promise.reject(new Error('EACCES'));
    expect(await isInsideAfterLinks(root, join(root, 'index.html'), failing)).toBe(false);
  });

  it.skipIf(!canLinkFiles)('refuses a broken link rather than treating it as absent', async () => {
    const broken = join(root, 'broken.png');
    await symlink(join(outside, 'gone'), broken, 'file');
    expect(await isInsideAfterLinks(root, broken, realpath)).toBe(false);
  });
});
