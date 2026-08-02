import { describe, expect, it } from 'vitest';
import type { UserSettings } from '@shared/types/domain';
import { defaultUserSettings } from '@core/domain/settings';
import {
  decideAdaptively,
  isWithinQuietHours,
  defaultAdaptiveThresholds,
  requiredCooldownSeconds,
  type AdaptiveDecisionInput,
  type InterruptionContext,
} from '@core/interventions/adaptiveInterventionPolicy';
import { assessRecovery, type RecoveryInputs } from '@core/recovery/recoveryState';

/**
 * When the product is allowed to interrupt.
 *
 * The bias under test throughout is toward silence. Nearly every case below
 * asserts that something is *not* suggested, which is the correct shape for a
 * product whose main failure mode is being muted.
 */

function settings(overrides: Partial<UserSettings> = {}): UserSettings {
  return { ...defaultUserSettings, ...overrides };
}

function context(overrides: Partial<InterruptionContext> = {}): InterruptionContext {
  return {
    focusModeActive: false,
    interventionsInLastHour: 0,
    consecutiveDismissals: 0,
    localMinuteOfDay: 14 * 60,
    secondsSinceRecoveryCompleted: null,
    ...overrides,
  };
}

function recoveryInputs(overrides: Partial<RecoveryInputs> = {}): RecoveryInputs {
  return {
    sessionActive: true,
    continuousNearWorkSeconds: 75 * 60,
    calibration: 'sufficient',
    completeBlinkShare: null,
    personalCompleteBlinkShare: null,
    secondsSinceLastBlink: null,
    blinksPerMinute: null,
    personalBlinksPerMinute: null,
    recentReportedDiscomfort: null,
    unresolvedRecommendations: 0,
    ...overrides,
  };
}

function decision(overrides: Partial<AdaptiveDecisionInput> = {}) {
  return decideAdaptively({
    recovery: assessRecovery(recoveryInputs()),
    settings: settings(),
    context: context(),
    hasPendingIntervention: false,
    secondsSinceLastDelivery: null,
    baseCooldownSeconds: 600,
    distanceViewingSeconds: 20,
    ...overrides,
  });
}

describe('suggesting something', () => {
  it('suggests a distance reset for a long unbroken stretch', () => {
    const result = decision();
    expect(result.suggestion?.type).toBe('distance-viewing-reset');
    expect(result.suggestion?.trigger).toBe('continuous-near-work');
    expect(result.suppressedBy).toBeNull();
  });

  it('suggests a blink reset when a long gap without a blink is what changed', () => {
    const result = decision({
      recovery: assessRecovery(
        recoveryInputs({ continuousNearWorkSeconds: 0, secondsSinceLastBlink: 90 }),
      ),
    });
    expect(result.suggestion?.type).toBe('voluntary-blink-reset');
    expect(result.suggestion?.trigger).toBe('long-time-since-blink');
  });

  it('never interrupts on blink completeness alone, however far it has fallen', () => {
    /**
     * This test previously asserted the opposite, and the opposite was wrong.
     *
     * Completeness classification has no ground-truth validation anywhere in
     * this repository — it is calibrated against synthetic depths and cannot
     * see lid-margin apposition at all. Interrupting someone's work on the
     * strength of it would present an unvalidated measurement as a finding, and
     * the user has no way to tell an experimental signal from a settled one
     * once a notification has fired.
     *
     * The factor is still computed and still shown in the development
     * diagnostics. It is excluded from the total that decides to interrupt, so
     * this is structural rather than a matter of the threshold not being met.
     */
    const collapsed = assessRecovery(
      recoveryInputs({
        continuousNearWorkSeconds: 0,
        completeBlinkShare: 0.01,
        personalCompleteBlinkShare: 0.95,
      }),
    );

    expect(collapsed.factors.map((factor) => factor.code)).toContain(
      'blink-completeness-declining',
    );
    expect(collapsed.state).toBe('normal');
    expect(decision({ recovery: collapsed }).suppressedBy).toBe('state-does-not-warrant');
  });

  it('cannot name an experimental signal as the reason for an interruption', () => {
    // Completeness collapsing alongside a genuine cause must not become the
    // stated reason, or an unvalidated measurement reaches the user as an
    // explanation for why they were interrupted.
    const result = decision({
      recovery: assessRecovery(
        recoveryInputs({ completeBlinkShare: 0.01, personalCompleteBlinkShare: 0.95 }),
      ),
    });
    expect(result.suggestion).not.toBeNull();
    expect(result.suggestion?.trigger).not.toBe('blink-completeness-declining');
    expect(result.suggestion?.reason).not.toContain('complete');
  });

  it('carries the assessment’s own sentence, so cause and copy cannot diverge', () => {
    const recovery = assessRecovery(recoveryInputs());
    const result = decision({ recovery });
    expect(result.suggestion?.reason).toBe(recovery.explanation);
  });

  it('never suggests anything the state does not warrant', () => {
    const result = decision({
      recovery: assessRecovery(recoveryInputs({ continuousNearWorkSeconds: 0 })),
    });
    expect(result.suggestion).toBeNull();
    expect(result.suppressedBy).toBe('state-does-not-warrant');
  });
});

describe('reasons not to interrupt', () => {
  it('says nothing when monitoring is off', () => {
    const result = decision({ settings: settings({ monitoringEnabled: false }) });
    expect(result.suppressedBy).toBe('monitoring-disabled');
  });

  it('says nothing while a suggestion is already on screen', () => {
    const result = decision({ hasPendingIntervention: true });
    expect(result.suppressedBy).toBe('already-pending');
  });

  it('respects quiet hours', () => {
    const result = decision({
      settings: settings({
        quietHoursEnabled: true,
        quietHoursStartMinute: 21 * 60,
        quietHoursEndMinute: 8 * 60,
      }),
      context: context({ localMinuteOfDay: 23 * 60 }),
    });
    expect(result.suppressedBy).toBe('quiet-hours');
  });

  it('respects focus mode', () => {
    const result = decision({ context: context({ focusModeActive: true }) });
    expect(result.suppressedBy).toBe('focus-mode');
  });

  it('respects the hourly ceiling regardless of what the signals say', () => {
    const result = decision({
      settings: settings({ maximumInterventionsPerHour: 2 }),
      context: context({ interventionsInLastHour: 2 }),
    });
    expect(result.suppressedBy).toBe('hourly-limit-reached');
  });

  it('respects the cooldown', () => {
    const result = decision({ secondsSinceLastDelivery: 60, baseCooldownSeconds: 600 });
    expect(result.suppressedBy).toBe('cooldown-active');
  });

  it('puts the user’s explicit preferences above the signals', () => {
    // Quiet hours is checked before the hourly count and the cooldown, so a
    // user who asked for silence gets silence and not a different explanation.
    const result = decision({
      settings: settings({
        quietHoursEnabled: true,
        quietHoursStartMinute: 0,
        quietHoursEndMinute: 23 * 60 + 59,
      }),
      context: context({ localMinuteOfDay: 60, interventionsInLastHour: 99 }),
    });
    expect(result.suppressedBy).toBe('quiet-hours');
  });
});

describe('quiet hours', () => {
  const window = (start: number, end: number): UserSettings =>
    settings({
      quietHoursEnabled: true,
      quietHoursStartMinute: start,
      quietHoursEndMinute: end,
    });

  it('is off entirely when not enabled', () => {
    expect(isWithinQuietHours(settings({ quietHoursEnabled: false }), 23 * 60)).toBe(false);
  });

  it('handles an ordinary daytime window', () => {
    expect(isWithinQuietHours(window(9 * 60, 17 * 60), 12 * 60)).toBe(true);
    expect(isWithinQuietHours(window(9 * 60, 17 * 60), 18 * 60)).toBe(false);
  });

  it('handles a window that crosses midnight', () => {
    const overnight = window(21 * 60, 8 * 60);
    expect(isWithinQuietHours(overnight, 23 * 60)).toBe(true);
    expect(isWithinQuietHours(overnight, 2 * 60)).toBe(true);
    expect(isWithinQuietHours(overnight, 12 * 60)).toBe(false);
  });

  it('treats an empty window as no window, never as the whole day', () => {
    // Silencing the product for twenty-four hours because two numbers happened
    // to match is a far worse failure than not silencing it at all.
    expect(isWithinQuietHours(window(60, 60), 60)).toBe(false);
  });

  it('excludes the end minute, so two adjacent windows cannot overlap', () => {
    expect(isWithinQuietHours(window(9 * 60, 17 * 60), 17 * 60)).toBe(false);
  });
});

describe('learning from dismissals', () => {
  const base = {
    recovery: assessRecovery(recoveryInputs()),
    settings: settings(),
    hasPendingIntervention: false,
    secondsSinceLastDelivery: null,
    baseCooldownSeconds: 600,
    distanceViewingSeconds: 20,
  };

  it('stretches the cooldown for a user who keeps dismissing', () => {
    const none = requiredCooldownSeconds({ ...base, context: context() });
    const three = requiredCooldownSeconds({
      ...base,
      context: context({ consecutiveDismissals: 3 }),
    });
    expect(three).toBeGreaterThan(none);
  });

  it('caps the backoff rather than growing without bound', () => {
    const four = requiredCooldownSeconds({
      ...base,
      context: context({ consecutiveDismissals: 4 }),
    });
    const forty = requiredCooldownSeconds({
      ...base,
      context: context({ consecutiveDismissals: 40 }),
    });
    expect(forty).toBe(four);
  });

  it('applies the intensity preference on top of the backoff', () => {
    const standard = requiredCooldownSeconds({ ...base, context: context() });
    const minimal = requiredCooldownSeconds({
      ...base,
      settings: settings({ interventionIntensity: 'minimal' }),
      context: context(),
    });
    expect(minimal).toBeGreaterThan(standard);
  });

  it('treats a negative dismissal count as none, not as a shorter wait', () => {
    const none = requiredCooldownSeconds({ ...base, context: context() });
    const negative = requiredCooldownSeconds({
      ...base,
      context: context({ consecutiveDismissals: -5 }),
    });
    expect(negative).toBe(none);
  });
});

describe('a completed recovery buys a short quiet period', () => {
  it('suppresses an automatic suggestion straight after a recovery was completed', () => {
    const result = decision({ context: context({ secondsSinceRecoveryCompleted: 30 }) });
    expect(result.suppressedBy).toBe('recent-recovery-completed');
  });

  it('reports the true reason rather than blaming the cooldown', () => {
    // A user who has just finished a break is not waiting on a cooldown — they
    // have already done the thing that would have been suggested.
    const result = decision({
      context: context({ secondsSinceRecoveryCompleted: 30 }),
      secondsSinceLastDelivery: null,
    });
    expect(result.suppressedBy).toBe('recent-recovery-completed');
  });

  it('releases once the quiet period has passed', () => {
    const result = decision({
      context: context({
        secondsSinceRecoveryCompleted: defaultAdaptiveThresholds.postRecoveryQuietSeconds + 1,
      }),
    });
    expect(result.suggestion).not.toBeNull();
  });

  it('does nothing at all before any recovery has been completed', () => {
    const result = decision({ context: context({ secondsSinceRecoveryCompleted: null }) });
    expect(result.suggestion).not.toBeNull();
  });

  it('is checked after the ceiling, so the harder limit still wins', () => {
    const result = decision({
      settings: settings({ maximumInterventionsPerHour: 1 }),
      context: context({ interventionsInLastHour: 1, secondsSinceRecoveryCompleted: 30 }),
    });
    expect(result.suppressedBy).toBe('hourly-limit-reached');
  });
});
