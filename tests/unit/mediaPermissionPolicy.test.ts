import { describe, expect, it } from 'vitest';
import {
  decideMediaPermission,
  normaliseMediaTypes,
  type MediaPermissionContext,
  type MediaPermissionRequest,
} from '@main/security/mediaPermissionPolicy';

/** Everything permitted: the only combination that should ever be allowed. */
const allowedRequest: MediaPermissionRequest = {
  permission: 'media',
  mediaTypes: ['video'],
  fromTrustedSender: true,
  fromTrustedOrigin: true,
};

const allowedContext: MediaPermissionContext = {
  assetsAvailable: true,
  userEnabledCamera: true,
  sessionActive: true,
  lifecycleAllowsCapture: true,
};

function decide(
  request: Partial<MediaPermissionRequest> = {},
  context: Partial<MediaPermissionContext> = {},
) {
  return decideMediaPermission(
    { ...allowedRequest, ...request },
    { ...allowedContext, ...context },
  );
}

describe('the one permitted case', () => {
  it('allows a trusted, video-only request during an active session', () => {
    expect(decide()).toEqual({ allowed: true });
  });
});

describe('session state is required, not just a preference', () => {
  it('denies when no session is running', () => {
    // This is the defect the policy exists to close: a stored preference is
    // not consent to observe at this moment.
    expect(decide({}, { sessionActive: false })).toEqual({
      allowed: false,
      reason: 'no-active-session',
    });
  });

  it('denies while the session is paused', () => {
    // A paused session reports itself as not actively monitoring.
    expect(decide({}, { sessionActive: false }).allowed).toBe(false);
  });

  it('denies once the session has ended', () => {
    expect(decide({}, { sessionActive: false }).allowed).toBe(false);
  });
});

describe('user preference and assets are required', () => {
  it('denies when the user has not enabled the camera', () => {
    expect(decide({}, { userEnabledCamera: false })).toEqual({
      allowed: false,
      reason: 'camera-not-enabled',
    });
  });

  it('denies when the verified model assets are missing', () => {
    expect(decide({}, { assetsAvailable: false })).toEqual({
      allowed: false,
      reason: 'assets-unavailable',
    });
  });
});

describe('audio is never granted under the media permission', () => {
  it('denies an audio-only request', () => {
    expect(decide({ mediaTypes: ['audio'] })).toEqual({
      allowed: false,
      reason: 'audio-requested',
    });
  });

  it('denies a combined audio and video request outright', () => {
    // Not partially granted: the whole request is refused.
    expect(decide({ mediaTypes: ['video', 'audio'] })).toEqual({
      allowed: false,
      reason: 'audio-requested',
    });
  });

  it('denies an unrecognised media type', () => {
    expect(decide({ mediaTypes: ['unknown'] })).toEqual({
      allowed: false,
      reason: 'unsupported-media-type',
    });
  });

  it('denies a request naming no media type at all', () => {
    expect(decide({ mediaTypes: [] })).toEqual({
      allowed: false,
      reason: 'unsupported-media-type',
    });
  });
});

describe('the requester must be our own window', () => {
  it('denies an untrusted sender', () => {
    expect(decide({ fromTrustedSender: false })).toEqual({
      allowed: false,
      reason: 'untrusted-sender',
    });
  });

  it('denies an untrusted origin', () => {
    expect(decide({ fromTrustedOrigin: false })).toEqual({
      allowed: false,
      reason: 'untrusted-origin',
    });
  });
});

describe('lifecycle can forbid capture', () => {
  it('denies while the application is quitting', () => {
    expect(decide({}, { lifecycleAllowsCapture: false })).toEqual({
      allowed: false,
      reason: 'lifecycle-forbids-capture',
    });
  });
});

describe('every unrelated permission is denied', () => {
  const others = [
    'geolocation',
    'notifications',
    'midi',
    'midiSysex',
    'pointerLock',
    'fullscreen',
    'openExternal',
    'clipboard-read',
    'display-capture',
    'usb',
    'serial',
    'hid',
  ];

  for (const permission of others) {
    it(`denies "${permission}" even when everything else is permitted`, () => {
      expect(decide({ permission })).toEqual({
        allowed: false,
        reason: 'not-a-media-request',
      });
    });
  }
});

describe('media type normalisation', () => {
  it('passes through video and audio', () => {
    expect(normaliseMediaTypes(['video', 'audio'])).toEqual(['video', 'audio']);
  });

  it('maps anything unrecognised to unknown rather than dropping it', () => {
    // Dropping an unknown entry would make the request look video-only.
    expect(normaliseMediaTypes(['video', 'screen'])).toEqual(['video', 'unknown']);
  });

  it('treats a missing list as empty, which the policy refuses', () => {
    expect(normaliseMediaTypes(undefined)).toEqual([]);
    expect(decide({ mediaTypes: normaliseMediaTypes(undefined) }).allowed).toBe(false);
  });
});
