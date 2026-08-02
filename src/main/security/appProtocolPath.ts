import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Resolves an `app://` request path to a file inside the renderer build output,
 * or refuses it.
 *
 * The previous check was `target.startsWith(rendererRoot)`, which is not
 * containment: a sibling directory such as `renderer-evil` shares that prefix
 * and would have passed. Prefix equality on strings is not the same question as
 * "is this path inside that directory", and this module asks the second one.
 *
 * Pure, so every hostile input can be tested without a running protocol
 * handler. Fails closed on anything it does not positively understand.
 */

export type PathRefusalReason =
  | 'unexpected-method'
  | 'unexpected-host'
  | 'malformed-url'
  | 'malformed-encoding'
  | 'nul-byte'
  | 'escapes-root';

export type ResolvedRequest =
  { ok: true; filePath: string } | { ok: false; reason: PathRefusalReason };

/** The only host the application serves; `app://-/index.html` style. */
const EXPECTED_HOST = '-';

/** Reading is all this scheme ever needs to do. */
const ALLOWED_METHODS = new Set(['GET', 'HEAD']);

export interface ResolveOptions {
  requestUrl: string;
  method: string;
  /** Absolute path of the renderer build output. */
  rendererRoot: string;
}

export function resolveAppRequest(options: ResolveOptions): ResolvedRequest {
  if (!ALLOWED_METHODS.has(options.method.toUpperCase())) {
    return { ok: false, reason: 'unexpected-method' };
  }

  let url: URL;
  try {
    url = new URL(options.requestUrl);
  } catch {
    return { ok: false, reason: 'malformed-url' };
  }

  // An unexpected host would mean the request was not built by this app.
  if (url.hostname !== EXPECTED_HOST && url.hostname !== '') {
    return { ok: false, reason: 'unexpected-host' };
  }

  // The raw path is inspected before `URL` normalisation, not after.
  //
  // The WHATWG parser silently collapses `..` segments — including `%2e%2e`,
  // which it treats as a dot — so by the time `url.pathname` is read, an
  // attempted climb has already been rewritten into an innocent-looking path.
  // That is contained, but it means an escape attempt would be quietly served
  // as a different file. Reading the raw string lets it be refused instead.
  const rawPath = extractRawPath(options.requestUrl);
  const rawSegments: string[] = [];
  for (const segment of rawPath.split(/[\\/]+/)) {
    if (segment === '' || segment === '.') {
      continue;
    }
    // Decoded exactly once. Decoding repeatedly is how double-encoded traversal
    // (`%252e%252e`) slips through: each pass reveals another layer.
    try {
      rawSegments.push(decodeURIComponent(segment));
    } catch {
      return { ok: false, reason: 'malformed-encoding' };
    }
  }

  if (rawSegments.some((segment) => segment.includes('\0'))) {
    return { ok: false, reason: 'nul-byte' };
  }
  if (rawSegments.includes('..')) {
    return { ok: false, reason: 'escapes-root' };
  }
  if (rawSegments.some((segment) => /^[a-zA-Z]:$/.test(segment))) {
    return { ok: false, reason: 'escapes-root' };
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return { ok: false, reason: 'malformed-encoding' };
  }

  if (decoded.includes('\0')) {
    return { ok: false, reason: 'nul-byte' };
  }

  const requested = decoded === '/' || decoded === '' ? '/index.html' : decoded;

  // Backslashes are path separators on Windows, so a request containing them is
  // structure, not ordinary characters, and must be split the same way.
  const segments = requested.split(/[\\/]+/).filter((segment) => segment !== '' && segment !== '.');

  // Climbs are refused outright rather than normalised away. Collapsing them
  // first would silently serve a different file than the one asked for, which
  // is safe but dishonest; an escape attempt should fail, not get rewritten.
  if (segments.includes('..')) {
    return { ok: false, reason: 'escapes-root' };
  }

  // A drive letter or UNC-style segment must never be honoured as the start of
  // an absolute path, or it would take over the resolution entirely.
  if (segments.some((segment) => /^[a-zA-Z]:$/.test(segment))) {
    return { ok: false, reason: 'escapes-root' };
  }

  const root = resolve(options.rendererRoot);
  const candidate = resolve(join(root, ...segments));

  // Belt and braces: even after the checks above, the resolved path is
  // confirmed to sit inside the root before it is served.
  if (!isInside(root, candidate)) {
    return { ok: false, reason: 'escapes-root' };
  }

  return { ok: true, filePath: candidate };
}

/**
 * The path portion of a URL exactly as it was written, before any parser has
 * normalised it. Query and fragment are dropped; everything else is preserved.
 */
function extractRawPath(requestUrl: string): string {
  const withoutScheme = requestUrl.replace(/^[a-zA-Z][\w+.-]*:\/\//, '');
  const afterHost = withoutScheme.slice(withoutScheme.search(/[\\/]/));
  const withoutQuery = afterHost.split(/[?#]/)[0] ?? '';
  return withoutQuery;
}

/**
 * True when `candidate` is `root` itself or genuinely beneath it.
 *
 * Uses `path.relative`, which answers the containment question directly: an
 * empty result means the root itself, and one that is absolute or starts with a
 * `..` segment means the path climbed out. That is what a prefix comparison
 * cannot express.
 */
export function isInside(root: string, candidate: string): boolean {
  const rootResolved = resolve(root);
  const candidateResolved = resolve(candidate);

  if (rootResolved === candidateResolved) {
    return true;
  }

  const rel = relative(rootResolved, candidateResolved);
  if (rel === '') {
    return true;
  }
  if (isAbsolute(rel)) {
    return false;
  }
  // Compared as a path segment, so a legitimate name beginning with two dots
  // is not mistaken for a climb.
  return !rel.split(sep).includes('..');
}

/**
 * Confirms a resolved file is still inside the asset root once symbolic links
 * are followed.
 *
 * `resolveAppRequest` reasons about the path as text. Text cannot tell you that
 * `out/renderer/logo.png` is a link to `C:\Users\me\.ssh\id_rsa` — every lexical
 * check passes, and the file served is not the file named. On Windows the same
 * applies to directory junctions and other reparse points, which `realpath`
 * resolves alike.
 *
 * The filesystem call is injected so the behaviour is testable without one, and
 * so the caller decides between the sync and async variants.
 *
 * Fails closed: if either path cannot be resolved — a broken link, a deleted
 * file, a permissions error — the answer is no.
 */
export async function isInsideAfterLinks(
  root: string,
  candidate: string,
  resolveLinks: (path: string) => Promise<string>,
): Promise<boolean> {
  try {
    const [realRoot, realCandidate] = await Promise.all([
      resolveLinks(root),
      resolveLinks(candidate),
    ]);
    return isInside(realRoot, realCandidate);
  } catch {
    return false;
  }
}

export function contentTypeFor(path: string): string {
  if (path.endsWith('.html')) return 'text/html; charset=utf-8';
  if (path.endsWith('.js') || path.endsWith('.mjs')) return 'text/javascript; charset=utf-8';
  if (path.endsWith('.css')) return 'text/css; charset=utf-8';
  if (path.endsWith('.wasm')) return 'application/wasm';
  if (path.endsWith('.json')) return 'application/json';
  if (path.endsWith('.png')) return 'image/png';
  if (path.endsWith('.svg')) return 'image/svg+xml';
  // The face-landmark model has no registered type; it is fetched as bytes.
  return 'application/octet-stream';
}
