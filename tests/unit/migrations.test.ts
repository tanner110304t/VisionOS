import { describe, expect, it } from 'vitest';
import { defaultUserSettings } from '@core/domain/settings';
import { migrateToCurrent } from '@infrastructure/persistence/migrations';
import { CURRENT_SCHEMA_VERSION } from '@shared/validation/persistence.schemas';
import { expectErr } from '../support/harness';

/** A complete version 1 document, as the original four-file layout produced. */
function v1Document(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    settings: {
      monitoringEnabled: true,
      cameraFeaturesEnabled: false,
      launchAtStartup: false,
      notificationsEnabled: true,
      interventionMode: 'assist',
      interventionIntensity: 'minimal',
      preferredWorkingDistance: 'typical',
      dataRetentionPreference: 'thirty-days',
      onboardingCompletedAt: '2026-01-01T09:00:00.000Z',
    },
    sessions: [
      {
        id: 'session-1',
        startedAt: '2026-01-01T09:00:00.000Z',
        endedAt: '2026-01-01T10:00:00.000Z',
        status: 'ended',
        activeDurationSeconds: 900,
        idleDurationSeconds: 120,
        meaningfulBreakCount: 2,
        cameraEnabled: false,
        mode: 'activity-only',
      },
    ],
    interventions: [
      {
        id: 'intervention-1',
        sessionId: 'session-1',
        type: 'distance-viewing-reset',
        reason: 'test',
        suggestedDurationSeconds: 20,
        deliveredAt: '2026-01-01T09:30:00.000Z',
        respondedAt: '2026-01-01T09:31:00.000Z',
        response: 'completed',
        postInterventionRating: 3,
      },
    ],
    checkIns: [
      {
        id: 'check-in-1',
        recordedAt: '2026-01-01T09:45:00.000Z',
        sessionId: 'session-1',
        overallDiscomfort: 4,
        dryness: 3,
        temporaryBlur: 2,
        focusingDifficulty: 1,
        headache: 0,
        optionalNotes: 'kept',
      },
    ],
    ...overrides,
  };
}

describe('migrating version 1 to the current version', () => {
  it('preserves every record without loss', () => {
    const result = migrateToCurrent(v1Document(), defaultUserSettings);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.migrated).toBe(true);
    // A version 1 document is carried through every intervening step.
    expect(result.value.appliedSteps).toEqual(['1->2', '2->3', '3->4', '4->5', '5->6']);
    expect(result.value.state.sessions).toHaveLength(1);
    expect(result.value.state.interventions).toHaveLength(1);
    expect(result.value.state.checkIns).toHaveLength(1);
    expect(result.value.state.checkIns[0]?.optionalNotes).toBe('kept');
    expect(result.value.state.interventions[0]?.postInterventionRating).toBe(3);
  });

  it('preserves the user settings and defaults the new field', () => {
    const result = migrateToCurrent(v1Document(), defaultUserSettings);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.state.settings.interventionMode).toBe('assist');
    expect(result.value.state.settings.dataRetentionPreference).toBe('thirty-days');
    expect(result.value.state.settings.closeToTrayNoticeShown).toBe(false);
  });

  it('records that a migrated session has no measured longest stretch', () => {
    const result = migrateToCurrent(v1Document(), defaultUserSettings);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Version 1 never stored this, so inventing a number would be dishonest.
    expect(result.value.state.sessions[0]?.longestContinuousNearWorkSeconds).toBe(0);
  });

  it('places the checkpoint at the session end so no unobserved time is added', () => {
    const result = migrateToCurrent(v1Document(), defaultUserSettings);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.state.sessions[0]?.checkpointedAt).toBe('2026-01-01T10:00:00.000Z');
  });

  it('leaves an open version 1 session open for reconciliation to close', () => {
    const document = v1Document({
      sessions: [
        {
          id: 'session-open',
          startedAt: '2026-01-01T09:00:00.000Z',
          endedAt: null,
          status: 'active',
          activeDurationSeconds: 60,
          idleDurationSeconds: 0,
          meaningfulBreakCount: 0,
          cameraEnabled: false,
          mode: 'activity-only',
        },
      ],
    });
    const result = migrateToCurrent(document, defaultUserSettings);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.state.sessions[0]?.status).toBe('active');
    expect(result.value.state.sessions[0]?.closureReason).toBeNull();
    expect(result.value.state.sessions[0]?.checkpointedAt).toBe('2026-01-01T09:00:00.000Z');
  });

  it('falls back to supplied settings when version 1 had none', () => {
    const result = migrateToCurrent(v1Document({ settings: null }), defaultUserSettings);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state.settings).toEqual(defaultUserSettings);
  });
});

describe('migrating version 2 to version 3', () => {
  /** A version 2 document: no blink aggregates, no intervention lifecycle. */
  function v2Document(): Record<string, unknown> {
    const v1 = v1Document();
    const migratedFromV1 = migrateToCurrent(v1, defaultUserSettings);
    if (!migratedFromV1.ok) throw new Error('fixture setup failed');

    return {
      schemaVersion: 2,
      settings: migratedFromV1.value.state.settings,
      sessions: migratedFromV1.value.state.sessions.map((session) => {
        const { blinkCount: _b, validObservationSeconds: _v, ...rest } = session;
        return rest;
      }),
      interventions: migratedFromV1.value.state.interventions.map((intervention) => {
        const { trigger: _t, notificationStatus: _n, snoozedUntil: _s, ...rest } = intervention;
        return rest;
      }),
      checkIns: migratedFromV1.value.state.checkIns,
    };
  }

  it('adds blink aggregates as zero rather than inventing observations', () => {
    const result = migrateToCurrent(v2Document(), defaultUserSettings);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Nothing was observing before this version, so zero is the truth.
    expect(result.value.state.sessions[0]?.blinkCount).toBe(0);
    expect(result.value.state.sessions[0]?.validObservationSeconds).toBe(0);
  });

  it('attributes existing suggestions to the only rule that could have made them', () => {
    const result = migrateToCurrent(v2Document(), defaultUserSettings);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state.interventions[0]?.trigger).toBe('continuous-near-work');
  });

  it('records that no notification was attempted for older suggestions', () => {
    const result = migrateToCurrent(v2Document(), defaultUserSettings);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state.interventions[0]?.notificationStatus).toBe('not-attempted');
    expect(result.value.state.interventions[0]?.snoozedUntil).toBeNull();
  });

  it('preserves the records that already existed', () => {
    const result = migrateToCurrent(v2Document(), defaultUserSettings);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.state.sessions[0]?.id).toBe('session-1');
    expect(result.value.state.checkIns[0]?.optionalNotes).toBe('kept');
    expect(result.value.state.settings.interventionMode).toBe('assist');
  });

  it('carries a version 2 document through the remaining steps', () => {
    const result = migrateToCurrent(v2Document(), defaultUserSettings);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.appliedSteps).toEqual(['2->3', '3->4', '4->5', '5->6']);
  });
});

describe('migrating version 3 to version 4', () => {
  /** A v3 document whose sessions carry the contradiction v3 allowed. */
  function v3Document(
    sessions: {
      blinkCount: number;
      validObservationSeconds: number;
      id: string;
      /** What v3 stored: whether the *preference* was on when the session began. */
      cameraEnabled?: boolean;
    }[],
  ): Record<string, unknown> {
    const migrated = migrateToCurrent(v1Document(), defaultUserSettings);
    if (!migrated.ok) throw new Error('fixture setup failed');
    const template = migrated.value.state.sessions[0];
    if (template === undefined) throw new Error('fixture setup failed');

    return {
      schemaVersion: 3,
      settings: migrated.value.state.settings,
      sessions: sessions.map((overrides) => ({
        ...template,
        ...overrides,
        cameraEnabled: overrides.cameraEnabled ?? false,
        // The v3 defect: `mode` was never updated, whatever happened.
        mode: 'activity-only',
      })),
      interventions: [],
      checkIns: migrated.value.state.checkIns,
    };
  }

  it('repairs a session with blink observations', () => {
    const result = migrateToCurrent(
      v3Document([{ id: 'observed', blinkCount: 42, validObservationSeconds: 300 }]),
      defaultUserSettings,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const session = result.value.state.sessions[0];
    expect(session?.cameraEnabled).toBe(true);
    expect(session?.mode).toBe('activity-and-camera');
    // The observations themselves are preserved exactly.
    expect(session?.blinkCount).toBe(42);
    expect(session?.validObservationSeconds).toBe(300);
  });

  it('repairs a session with usable-signal time but no blinks', () => {
    const result = migrateToCurrent(
      v3Document([{ id: 'signal-only', blinkCount: 0, validObservationSeconds: 120 }]),
      defaultUserSettings,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state.sessions[0]?.cameraEnabled).toBe(true);
  });

  it('does not over-infer camera use for a session with no observations', () => {
    // Zero observations prove nothing either way: the camera may have been off,
    // or on and never producing a usable signal. Guessing would swap one false
    // record for another.
    const result = migrateToCurrent(
      v3Document([{ id: 'quiet', blinkCount: 0, validObservationSeconds: 0 }]),
      defaultUserSettings,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const session = result.value.state.sessions[0];
    expect(session?.cameraEnabled).toBe(false);
    expect(session?.mode).toBe('activity-only');
  });

  it('repairs only the contradictory sessions in a mixed document', () => {
    const result = migrateToCurrent(
      v3Document([
        { id: 'observed', blinkCount: 10, validObservationSeconds: 60 },
        { id: 'quiet', blinkCount: 0, validObservationSeconds: 0 },
      ]),
      defaultUserSettings,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.state.sessions[0]?.cameraEnabled).toBe(true);
    expect(result.value.state.sessions[1]?.cameraEnabled).toBe(false);
  });

  it('clears an unproven camera claim rather than leaving a contradiction', () => {
    /**
     * The commonest legacy record: the user had the camera preference on, so v3
     * wrote `cameraEnabled: true`, but `mode` stayed `activity-only` and no
     * observations were ever recorded — the camera may have been refused,
     * missing, or busy.
     *
     * Under the v4 meaning of the field ("the camera was actually used") there
     * is no evidence for the claim, so it is cleared. Nothing proven is lost;
     * an unproven assertion is.
     */
    const result = migrateToCurrent(
      v3Document([
        { id: 'preference-on', blinkCount: 0, validObservationSeconds: 0, cameraEnabled: true },
      ]),
      defaultUserSettings,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const session = result.value.state.sessions[0];
    expect(session?.cameraEnabled).toBe(false);
    expect(session?.mode).toBe('activity-only');
  });

  it('leaves no session where the two camera fields disagree', () => {
    // The invariant the v4 schema enforces. If the migration could emit a
    // contradictory record, every future read of that store would fail.
    const result = migrateToCurrent(
      v3Document([
        { id: 'a', blinkCount: 5, validObservationSeconds: 30, cameraEnabled: false },
        { id: 'b', blinkCount: 0, validObservationSeconds: 0, cameraEnabled: true },
        { id: 'c', blinkCount: 0, validObservationSeconds: 0, cameraEnabled: false },
        { id: 'd', blinkCount: 3, validObservationSeconds: 0, cameraEnabled: true },
      ]),
      defaultUserSettings,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    for (const session of result.value.state.sessions) {
      expect(session.cameraEnabled).toBe(session.mode === 'activity-and-camera');
    }
  });

  it('is deterministic: migrating the same document twice gives the same result', () => {
    const document = v3Document([
      { id: 'a', blinkCount: 7, validObservationSeconds: 40, cameraEnabled: false },
      { id: 'b', blinkCount: 0, validObservationSeconds: 0, cameraEnabled: true },
    ]);
    const first = migrateToCurrent(document, defaultUserSettings);
    const second = migrateToCurrent(document, defaultUserSettings);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.value.state).toEqual(second.value.state);
  });

  it('is idempotent: a migrated document is already at rest', () => {
    const migrated = migrateToCurrent(
      v3Document([{ id: 'a', blinkCount: 7, validObservationSeconds: 40 }]),
      defaultUserSettings,
    );
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;

    const again = migrateToCurrent(
      // The constant, not a literal: this asserts "already current", which is a
      // different claim from "version 5" and stays true when the version moves.
      { schemaVersion: CURRENT_SCHEMA_VERSION, ...migrated.value.state },
      defaultUserSettings,
    );
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.value.appliedSteps).toEqual([]);
    expect(again.value.state).toEqual(migrated.value.state);
  });

  it('applies only the one step from version 3', () => {
    const result = migrateToCurrent(
      v3Document([{ id: 'a', blinkCount: 1, validObservationSeconds: 1 }]),
      defaultUserSettings,
    );
    expect(result.ok && result.value.appliedSteps).toEqual(['3->4', '4->5', '5->6']);
  });

  it('carries a version 1 document through every step', () => {
    const result = migrateToCurrent(v1Document(), defaultUserSettings);
    expect(result.ok && result.value.appliedSteps).toEqual([
      '1->2',
      '2->3',
      '3->4',
      '4->5',
      '5->6',
    ]);
  });
});

describe('migration is idempotent', () => {
  it('does not migrate a document that is already current', () => {
    const first = migrateToCurrent(v1Document(), defaultUserSettings);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const asStored = { schemaVersion: CURRENT_SCHEMA_VERSION, ...first.value.state };
    const second = migrateToCurrent(asStored, defaultUserSettings);
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    expect(second.value.migrated).toBe(false);
    expect(second.value.appliedSteps).toEqual([]);
    expect(second.value.state).toEqual(first.value.state);
  });
});

describe('refusing data this build cannot handle', () => {
  it('refuses a document from a newer version rather than downgrading it', () => {
    const result = migrateToCurrent(
      { schemaVersion: CURRENT_SCHEMA_VERSION + 1, anything: true },
      defaultUserSettings,
    );
    const message = expectErr(result);
    expect(message).toContain('newer');
    expect(message).toContain('Update the application');
  });

  it('refuses a document with no version marker', () => {
    expect(expectErr(migrateToCurrent({ sessions: [] }, defaultUserSettings))).toContain(
      'no readable version marker',
    );
  });

  it('refuses a version 1 document with a malformed record', () => {
    const document = v1Document({ sessions: [{ id: 'broken' }] });
    expect(expectErr(migrateToCurrent(document, defaultUserSettings))).toContain(
      'not a readable version 1 document',
    );
  });

  it('refuses a version 1 check-in outside the 0-10 scale', () => {
    const document = v1Document({
      checkIns: [
        {
          id: 'check-in-1',
          recordedAt: '2026-01-01T09:45:00.000Z',
          sessionId: null,
          overallDiscomfort: 99,
          dryness: 3,
          temporaryBlur: 2,
          focusingDifficulty: 1,
          headache: 0,
          optionalNotes: null,
        },
      ],
    });
    expect(expectErr(migrateToCurrent(document, defaultUserSettings))).toContain('version 1');
  });
});

describe('migrating version 4 to version 5', () => {
  /**
   * Version 5 adds the interruption controls. Settings only, so the risk is not
   * that something is transformed wrongly — it is that an existing document
   * stops parsing, which would present to the user as total data loss.
   */
  function v4Document(settingsOverrides: Record<string, unknown> = {}): Record<string, unknown> {
    const {
      quietHoursEnabled: _a,
      quietHoursStartMinute: _b,
      quietHoursEndMinute: _c,
      maximumInterventionsPerHour: _d,
      ...preV5Settings
    } = defaultUserSettings;

    return {
      schemaVersion: 4,
      settings: { ...preV5Settings, interventionIntensity: 'frequent', ...settingsOverrides },
      sessions: [],
      interventions: [],
      checkIns: [],
    };
  }

  it('reads a version 4 document that has none of the new fields', () => {
    const result = migrateToCurrent(v4Document(), defaultUserSettings);
    expect(result.ok).toBe(true);
  });

  it('fills the new settings from the defaults', () => {
    const result = migrateToCurrent(v4Document(), defaultUserSettings);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.state.settings.quietHoursEnabled).toBe(
      defaultUserSettings.quietHoursEnabled,
    );
    expect(result.value.state.settings.maximumInterventionsPerHour).toBe(
      defaultUserSettings.maximumInterventionsPerHour,
    );
  });

  it('leaves quiet hours off, so nobody is silenced by a window they did not choose', () => {
    const result = migrateToCurrent(v4Document(), defaultUserSettings);
    expect(result.ok && result.value.state.settings.quietHoursEnabled).toBe(false);
  });

  it('preserves every setting the user had already chosen', () => {
    const result = migrateToCurrent(
      v4Document({ interventionMode: 'assist', cameraFeaturesEnabled: true }),
      defaultUserSettings,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.state.settings.interventionMode).toBe('assist');
    expect(result.value.state.settings.cameraFeaturesEnabled).toBe(true);
    expect(result.value.state.settings.interventionIntensity).toBe('frequent');
  });

  it('applies exactly one step from version 4', () => {
    const result = migrateToCurrent(v4Document(), defaultUserSettings);
    expect(result.ok && result.value.appliedSteps).toEqual(['4->5', '5->6']);
  });

  it('refuses a document from a newer build rather than rewriting it', () => {
    const result = migrateToCurrent({ ...v4Document(), schemaVersion: 6 }, defaultUserSettings);
    expect(result.ok).toBe(false);
  });
});
