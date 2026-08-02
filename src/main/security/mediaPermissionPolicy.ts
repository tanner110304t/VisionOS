/**
 * The camera permission decision, as a pure function.
 *
 * It lives apart from the Electron handlers so every branch can be tested
 * without a browser window. The privacy promise — "the camera is open only
 * while you have asked for it and a session is running" — has to be enforced
 * here, in the main process, rather than relying on the renderer to behave.
 * A compromised or buggy renderer calling `getUserMedia` must be refused by
 * this policy, not by the code that was compromised.
 *
 * Everything fails closed: the decision starts as denied and is granted only
 * when every condition is met.
 */

export type MediaKind = 'video' | 'audio' | 'unknown';

export interface MediaPermissionRequest {
  /** The Electron permission string being asked for. */
  permission: string;
  /** Media types requested, as reported by Electron's request details. */
  mediaTypes: MediaKind[];
  /** True when the request came from the application's own window. */
  fromTrustedSender: boolean;
  /** True when the requesting frame's origin is the application's own. */
  fromTrustedOrigin: boolean;
}

export interface MediaPermissionContext {
  /** Verified local model and WASM assets are present. */
  assetsAvailable: boolean;
  /** The user has explicitly turned camera monitoring on. */
  userEnabledCamera: boolean;
  /** A session is actively running — not absent, paused, ended, or interrupted. */
  sessionActive: boolean;
  /** The application is shutting down, locked, or otherwise not observing. */
  lifecycleAllowsCapture: boolean;
}

export type PermissionDenialReason =
  | 'not-a-media-request'
  | 'untrusted-sender'
  | 'untrusted-origin'
  | 'audio-requested'
  | 'unsupported-media-type'
  | 'assets-unavailable'
  | 'camera-not-enabled'
  | 'no-active-session'
  | 'lifecycle-forbids-capture';

export type MediaPermissionDecision =
  { allowed: true } | { allowed: false; reason: PermissionDenialReason };

/**
 * Decides a single permission request.
 *
 * Order matters only for the quality of the logged reason, not the outcome:
 * the cheapest and least sensitive checks come first so a denial is attributed
 * to the most specific cause.
 */
export function decideMediaPermission(
  request: MediaPermissionRequest,
  context: MediaPermissionContext,
): MediaPermissionDecision {
  if (request.permission !== 'media') {
    return { allowed: false, reason: 'not-a-media-request' };
  }
  if (!request.fromTrustedSender) {
    return { allowed: false, reason: 'untrusted-sender' };
  }
  if (!request.fromTrustedOrigin) {
    return { allowed: false, reason: 'untrusted-origin' };
  }

  // `media` covers microphone as well as camera. The application never records
  // audio, so any request mentioning it is refused outright rather than
  // partially granted.
  if (request.mediaTypes.includes('audio')) {
    return { allowed: false, reason: 'audio-requested' };
  }
  if (request.mediaTypes.length === 0 || request.mediaTypes.some((kind) => kind !== 'video')) {
    return { allowed: false, reason: 'unsupported-media-type' };
  }

  if (!context.assetsAvailable) {
    return { allowed: false, reason: 'assets-unavailable' };
  }
  if (!context.userEnabledCamera) {
    return { allowed: false, reason: 'camera-not-enabled' };
  }
  // The decisive addition: a preference alone is not consent to observe now.
  // Outside an active session there is nothing to observe, so nothing is
  // permitted — including while paused.
  if (!context.sessionActive) {
    return { allowed: false, reason: 'no-active-session' };
  }
  if (!context.lifecycleAllowsCapture) {
    return { allowed: false, reason: 'lifecycle-forbids-capture' };
  }

  return { allowed: true };
}

/**
 * Normalises Electron's reported media types. An unrecognised entry becomes
 * `unknown`, which the policy refuses — an unknown capture kind is not a
 * reason to be permissive.
 */
export function normaliseMediaTypes(raw: readonly string[] | undefined): MediaKind[] {
  if (raw === undefined) {
    return [];
  }
  return raw.map((entry) => (entry === 'video' || entry === 'audio' ? entry : 'unknown'));
}

/** A short, non-sensitive log line. Carries no URL, frame content, or user data. */
export function describeDecision(permission: string, decision: MediaPermissionDecision): string {
  return decision.allowed
    ? `Allowed a video-only camera request for "${permission}"`
    : `Denied "${permission}" (${decision.reason})`;
}
