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
    expect(result.value.appliedSteps).toEqual(['1->2', '2->3']);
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

  it('applies only the one step from version 2', () => {
    const result = migrateToCurrent(v2Document(), defaultUserSettings);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.appliedSteps).toEqual(['2->3']);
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
