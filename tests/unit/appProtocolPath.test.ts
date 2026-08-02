import { resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isInside, resolveAppRequest } from '@main/security/appProtocolPath';

const ROOT = resolve('C:/app/out/renderer');

function request(pathname: string, method = 'GET') {
  return resolveAppRequest({
    requestUrl: `app://-${pathname}`,
    method,
    rendererRoot: ROOT,
  });
}

describe('legitimate requests are served', () => {
  it('serves the root as index.html', () => {
    const result = request('/');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.filePath).toBe(resolve(ROOT, 'index.html'));
  });

  it('serves index.html directly', () => {
    const result = request('/index.html');
    expect(result.ok && result.filePath).toBe(resolve(ROOT, 'index.html'));
  });

  it('serves a nested asset', () => {
    const result = request('/assets/index-abc123.js');
    expect(result.ok && result.filePath).toBe(resolve(ROOT, 'assets', 'index-abc123.js'));
  });

  it('serves the model asset', () => {
    const result = request('/vision/models/face_landmarker.task');
    expect(result.ok && result.filePath).toBe(
      resolve(ROOT, 'vision', 'models', 'face_landmarker.task'),
    );
  });

  it('serves the WASM runtime', () => {
    const result = request('/vision/wasm/vision_wasm_internal.wasm');
    expect(result.ok).toBe(true);
  });

  it('allows a name that merely begins with dots', () => {
    // `..foo` is a legitimate file name, not a climb. Segment-wise comparison
    // is what makes this distinguishable.
    expect(request('/assets/..foo.js').ok).toBe(true);
  });
});

describe('traversal is refused', () => {
  it('refuses plain ../ traversal', () => {
    const result = request('/../secrets.txt');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('escapes-root');
  });

  it('refuses deep traversal', () => {
    expect(request('/../../../../Windows/System32/config/SAM').ok).toBe(false);
  });

  it('refuses percent-encoded traversal', () => {
    expect(request('/%2e%2e/%2e%2e/secrets.txt').ok).toBe(false);
  });

  it('refuses backslash traversal', () => {
    expect(request('/..\\..\\secrets.txt').ok).toBe(false);
  });

  it('refuses encoded backslash traversal', () => {
    expect(request('/%2e%2e%5c%2e%2e%5csecrets.txt').ok).toBe(false);
  });

  it('does not decode twice, so double-encoding cannot smuggle a climb', () => {
    // %252e decodes once to %2e, which is a literal file name, not a segment.
    const result = request('/%252e%252e/secrets.txt');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.filePath.startsWith(ROOT)).toBe(true);
  });
});

describe('the sibling-prefix bypass is closed', () => {
  it('refuses a sibling directory sharing the root prefix', () => {
    // This is the case the old `startsWith` check let through: the string
    // `C:/app/out/renderer-evil/...` begins with `C:/app/out/renderer`.
    expect(isInside(ROOT, resolve('C:/app/out/renderer-evil/payload.js'))).toBe(false);
  });

  it('refuses a sibling reached by traversal', () => {
    expect(request('/../renderer-evil/payload.js').ok).toBe(false);
  });

  it('still accepts the root itself', () => {
    expect(isInside(ROOT, ROOT)).toBe(true);
  });

  it('still accepts a genuine descendant', () => {
    expect(isInside(ROOT, resolve(ROOT, 'assets', 'app.js'))).toBe(true);
  });

  it('refuses a parent directory', () => {
    expect(isInside(ROOT, resolve('C:/app/out'))).toBe(false);
  });
});

describe('absolute and UNC paths cannot take over the resolution', () => {
  it('refuses an absolute Windows path in the request', () => {
    const result = request('/C:/Windows/System32/drivers/etc/hosts');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('escapes-root');
  });

  it('contains a UNC-style path rather than reaching a remote host', () => {
    // The leading separators collapse, so the host name is treated as an
    // ordinary segment beneath the root instead of a network location.
    const result = request('//attacker-host/share/payload.js');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(isInside(ROOT, result.filePath)).toBe(true);
  });
});

describe('malformed input fails closed', () => {
  it('refuses malformed percent encoding', () => {
    const result = request('/%E0%A4%A');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('malformed-encoding');
  });

  it('refuses a NUL byte', () => {
    const result = request('/index.html%00.png');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('nul-byte');
  });

  it('refuses an unexpected host', () => {
    const result = resolveAppRequest({
      requestUrl: 'app://elsewhere/index.html',
      method: 'GET',
      rendererRoot: ROOT,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('unexpected-host');
  });
});

describe('only read methods are served', () => {
  it('allows GET', () => {
    expect(request('/index.html', 'GET').ok).toBe(true);
  });

  it('allows HEAD', () => {
    expect(request('/index.html', 'HEAD').ok).toBe(true);
  });

  it('refuses POST', () => {
    const result = request('/index.html', 'POST');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('unexpected-method');
  });

  it('refuses DELETE', () => {
    expect(request('/index.html', 'DELETE').ok).toBe(false);
  });
});

describe('containment is separator-aware', () => {
  it('treats path segments, not string prefixes', () => {
    const root = resolve(`C:${sep}a${sep}b`);
    expect(isInside(root, resolve(`C:${sep}a${sep}bc`))).toBe(false);
    expect(isInside(root, resolve(`C:${sep}a${sep}b${sep}c`))).toBe(true);
  });
});
