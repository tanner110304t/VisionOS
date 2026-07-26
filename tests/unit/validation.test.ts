import { describe, expect, it } from 'vitest';
import { appSnapshotSchema } from '@shared/validation/ipc.schemas';
import {
  interventionResponseInputSchema,
  symptomCheckInInputSchema,
  userSettingsSchema,
  userSettingsUpdateSchema,
} from '@shared/validation/domain.schemas';
import { parseWith } from '@shared/validation/parse';
import { defaultUserSettings } from '@core/domain/settings';
import { resolveThresholds } from '@shared/config/thresholds';

describe('user settings validation', () => {
  it('accepts the shipped defaults', () => {
    expect(parseWith(userSettingsSchema, defaultUserSettings).ok).toBe(true);
  });

  it('rejects an unknown intervention mode', () => {
    const result = parseWith(userSettingsUpdateSchema, { interventionMode: 'active' });
    expect(result.ok).toBe(false);
  });

  it('accepts enabling camera features, now that blink monitoring exists', () => {
    // Enabling the preference does not by itself open the camera: the operating
    // system still has to grant permission, and the main process only allows
    // the request while this setting is on.
    expect(parseWith(userSettingsUpdateSchema, { cameraFeaturesEnabled: true }).ok).toBe(true);
  });

  it('allows explicitly disabling camera features', () => {
    expect(parseWith(userSettingsUpdateSchema, { cameraFeaturesEnabled: false }).ok).toBe(true);
  });

  it('rejects a non-boolean toggle', () => {
    expect(parseWith(userSettingsUpdateSchema, { monitoringEnabled: 'yes' }).ok).toBe(false);
  });

  it('accepts a partial update', () => {
    expect(parseWith(userSettingsUpdateSchema, { notificationsEnabled: false }).ok).toBe(true);
  });
});

describe('symptom check-in validation', () => {
  const valid = {
    overallDiscomfort: 4,
    dryness: 6,
    temporaryBlur: 0,
    focusingDifficulty: 2,
    headache: 10,
    optionalNotes: null,
  };

  it('accepts whole numbers across the full 0–10 scale', () => {
    expect(parseWith(symptomCheckInInputSchema, valid).ok).toBe(true);
  });

  it('rejects a value above 10', () => {
    expect(parseWith(symptomCheckInInputSchema, { ...valid, dryness: 11 }).ok).toBe(false);
  });

  it('rejects a negative value', () => {
    expect(parseWith(symptomCheckInInputSchema, { ...valid, headache: -1 }).ok).toBe(false);
  });

  it('rejects a fractional value', () => {
    expect(parseWith(symptomCheckInInputSchema, { ...valid, dryness: 3.5 }).ok).toBe(false);
  });

  it('rejects a missing category', () => {
    const { headache: _headache, ...incomplete } = valid;
    expect(parseWith(symptomCheckInInputSchema, incomplete).ok).toBe(false);
  });

  it('rejects notes longer than the stated limit', () => {
    const result = parseWith(symptomCheckInInputSchema, {
      ...valid,
      optionalNotes: 'x'.repeat(501),
    });
    expect(result.ok).toBe(false);
  });

  it('returns a readable message rather than a raw schema error', () => {
    const result = parseWith(symptomCheckInInputSchema, { ...valid, dryness: 99 });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error).toMatch(/dryness/i);
  });
});

describe('IPC contract validation', () => {
  it('rejects an intervention response that is not completed or dismissed', () => {
    const result = parseWith(interventionResponseInputSchema, {
      interventionId: 'abc',
      response: 'expired',
      postInterventionRating: null,
    });
    expect(result.ok).toBe(false);
  });

  it('rejects an empty intervention id', () => {
    const result = parseWith(interventionResponseInputSchema, {
      interventionId: '',
      response: 'completed',
      postInterventionRating: null,
    });
    expect(result.ok).toBe(false);
  });

  it('accepts a well-formed response with an optional rating', () => {
    expect(
      parseWith(interventionResponseInputSchema, {
        interventionId: 'abc',
        response: 'completed',
        postInterventionRating: 7,
      }).ok,
    ).toBe(true);
  });

  it('requires the snapshot to declare camera features unavailable', () => {
    const snapshot = {
      appVersion: '0.1.0',
      platform: 'win32',
      isDevelopment: true,
      mockSensorsEnabled: false,
      cameraFeaturesAvailable: true,
      thresholds: resolveThresholds({ isDevelopment: true }).thresholds,
      settings: defaultUserSettings,
      session: null,
      currentSessionElapsedSeconds: 0,
      loads: {},
      pendingIntervention: null,
      recentInterventions: [],
      recentCheckIns: [],
      lastSessionSummary: null,
      generatedAt: new Date().toISOString(),
    };
    expect(parseWith(appSnapshotSchema, snapshot).ok).toBe(false);
  });
});

describe('threshold configuration', () => {
  it('uses shorter thresholds in development than in production', () => {
    const development = resolveThresholds({ isDevelopment: true }).thresholds;
    const production = resolveThresholds({ isDevelopment: false }).thresholds;
    expect(development.nearWorkModerateAfterSeconds).toBeLessThan(
      production.nearWorkModerateAfterSeconds,
    );
  });

  it('applies a valid environment override', () => {
    const { thresholds, ignoredOverrides } = resolveThresholds({
      isDevelopment: false,
      environment: { VW_NEAR_WORK_MODERATE_SECONDS: '90' },
    });
    expect(thresholds.nearWorkModerateAfterSeconds).toBe(90);
    expect(ignoredOverrides).toHaveLength(0);
  });

  it('ignores a non-numeric override instead of crashing', () => {
    const { thresholds, ignoredOverrides } = resolveThresholds({
      isDevelopment: false,
      environment: { VW_IDLE_THRESHOLD_SECONDS: 'soon' },
    });
    expect(thresholds.idleThresholdSeconds).toBe(60);
    expect(ignoredOverrides).toContain('VW_IDLE_THRESHOLD_SECONDS');
  });

  it('falls back when an override would make the elevated state unreachable', () => {
    const { thresholds, ignoredOverrides } = resolveThresholds({
      isDevelopment: false,
      environment: { VW_NEAR_WORK_MODERATE_SECONDS: '9999' },
    });
    expect(thresholds.nearWorkModerateAfterSeconds).toBe(20 * 60);
    expect(ignoredOverrides.length).toBeGreaterThan(0);
  });
});
