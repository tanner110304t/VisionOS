import { describe, expect, it } from 'vitest';
import { consistentSessionSchema, v4DocumentSchema } from '@shared/validation/persistence.schemas';
import { persistedSessionSchema } from '@shared/validation/domain.schemas';
import { parseWith } from '@shared/validation/parse';
import { defaultUserSettings } from '@core/domain/settings';

/**
 * `cameraEnabled` and `mode` state the same fact — whether the camera was ever
 * actually used during a session. A record where they disagree does not hold a
 * wrong value; it asserts two contradictory things at once, and there is no
 * honest way to choose between them at read time.
 *
 * The application maintains the invariant through `markCameraUsed`, which is the
 * only place either field changes and changes both together. These tests assert
 * that the stored form enforces it too, so a future regression is caught at the
 * boundary instead of producing records nobody can interpret.
 */

function session(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'session-1',
    startedAt: '2026-01-01T09:00:00.000Z',
    endedAt: '2026-01-01T10:00:00.000Z',
    status: 'ended',
    activeDurationSeconds: 900,
    idleDurationSeconds: 120,
    meaningfulBreakCount: 2,
    cameraEnabled: false,
    mode: 'activity-only',
    closureReason: 'user-ended',
    continuousNearWorkSeconds: 0,
    longestContinuousNearWorkSeconds: 0,
    currentIdleRunSeconds: 0,
    breakCreditedForCurrentIdleRun: false,
    checkpointedAt: '2026-01-01T10:00:00.000Z',
    blinkCount: 0,
    validObservationSeconds: 0,
    ...overrides,
  };
}

function document(sessions: Record<string, unknown>[]): Record<string, unknown> {
  return {
    schemaVersion: 4,
    settings: defaultUserSettings,
    sessions,
    interventions: [],
    checkIns: [],
  };
}

describe('the two camera fields must agree', () => {
  it('accepts a session that never used the camera', () => {
    const result = parseWith(consistentSessionSchema, session());
    expect(result.ok).toBe(true);
  });

  it('accepts a session that did use the camera', () => {
    const result = parseWith(
      consistentSessionSchema,
      session({ cameraEnabled: true, mode: 'activity-and-camera', blinkCount: 30 }),
    );
    expect(result.ok).toBe(true);
  });

  it('refuses camera use recorded against an activity-only mode', () => {
    const result = parseWith(consistentSessionSchema, session({ cameraEnabled: true }));
    expect(result.ok).toBe(false);
  });

  it('refuses a camera mode recorded against no camera use', () => {
    const result = parseWith(consistentSessionSchema, session({ mode: 'activity-and-camera' }));
    expect(result.ok).toBe(false);
  });

  it('rejects the whole document when any one session contradicts itself', () => {
    // A single bad record must not be silently dropped, leaving the user with a
    // history quietly missing a day.
    const result = parseWith(
      v4DocumentSchema,
      document([
        session({ id: 'good' }),
        session({ id: 'bad', cameraEnabled: true }),
        session({ id: 'also-good', cameraEnabled: true, mode: 'activity-and-camera' }),
      ]),
    );
    expect(result.ok).toBe(false);
  });

  it('accepts a document where every session is consistent', () => {
    const result = parseWith(
      v4DocumentSchema,
      document([
        session({ id: 'a' }),
        session({ id: 'b', cameraEnabled: true, mode: 'activity-and-camera' }),
      ]),
    );
    expect(result.ok).toBe(true);
  });

  it('names the offending field, so a failure is diagnosable', () => {
    const result = parseWith(consistentSessionSchema, session({ cameraEnabled: true }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('cameraEnabled');
  });
});

describe('older documents may still contain the contradiction', () => {
  it('leaves the underlying session schema permissive', () => {
    /**
     * Versions 1 to 3 legitimately hold contradictory records: `cameraEnabled`
     * used to mean "the preference was on at session start" and `mode` was
     * always `activity-only`. Those documents have to parse or they could never
     * be migrated — the invariant belongs to version 4 onward, which is why it
     * lives on the v4 document rather than on the shared session shape.
     */
    const result = parseWith(persistedSessionSchema, session({ cameraEnabled: true }));
    expect(result.ok).toBe(true);
  });
});
