import { describe, expect, it } from 'vitest';
import type { Intervention, UserSettings } from '@shared/types/domain';
import { defaultUserSettings } from '@core/domain/settings';
import { NearWorkInterventionPolicy } from '@core/interventions/nearWorkInterventionPolicy';
import { evaluateLoads } from '@core/scoring';
import {
  applyTick,
  pauseSession,
  startSession,
  type SessionRuntimeState,
} from '@core/sessions/sessionState';
import {
  makeAdaptiveContext,
  makeIntervention,
  START_TIME,
  testThresholds,
} from '../support/fixtures';
import type { BlinkSignal } from '@core/interventions/interventionPolicy';

const policy = new NearWorkInterventionPolicy();

function workedFor(seconds: number): SessionRuntimeState {
  let state = startSession({ id: 'session-1', startedAt: START_TIME });
  for (let elapsed = 0; elapsed < seconds; elapsed += 1) {
    state = applyTick(state, { deltaSeconds: 1, systemIdleSeconds: 0 }, testThresholds);
  }
  return state;
}

function decide(options: {
  state: SessionRuntimeState;
  settings?: Partial<UserSettings>;
  pendingIntervention?: Intervention | null;
  lastDeliveredAt?: string | null;
  blink?: Partial<BlinkSignal>;
  now?: Date;
}) {
  const settings: UserSettings = { ...defaultUserSettings, ...options.settings };
  return policy.decide({
    state: options.state,
    loads: evaluateLoads({
      state: options.state,
      thresholds: testThresholds,
      mockSensorsEnabled: false,
      now: options.now ?? START_TIME,
    }),
    settings,
    thresholds: testThresholds,
    pendingIntervention: options.pendingIntervention ?? null,
    lastDeliveredAt: options.lastDeliveredAt ?? null,
    // The legacy policy ignores this; it is required by the shared input.
    adaptive: makeAdaptiveContext(),
    // No camera by default, which is the degraded mode most tests describe.
    blink: {
      blinksPerMinute: null,
      secondsSinceLastBlink: null,
      validObservationSeconds: 0,
      ...options.blink,
    },
    now: options.now ?? START_TIME,
  });
}

const pendingIntervention: Intervention = makeIntervention({
  deliveredAt: START_TIME.toISOString(),
});

describe('intervention triggering', () => {
  it('does not suggest anything while near-work load is low', () => {
    expect(decide({ state: workedFor(10) })).toBeNull();
  });

  it('does not suggest anything at moderate load', () => {
    expect(decide({ state: workedFor(40) })).toBeNull();
  });

  it('suggests a distance-viewing reset once load is elevated', () => {
    const suggestion = decide({ state: workedFor(60) });
    expect(suggestion?.type).toBe('distance-viewing-reset');
    expect(suggestion?.suggestedDurationSeconds).toBe(testThresholds.distanceViewingResetSeconds);
  });

  it('explains why it fired in plain language', () => {
    const suggestion = decide({ state: workedFor(120) });
    expect(suggestion?.reason).toContain('2 minutes');
  });

  it('never suggests an intervention type whose sensors do not exist', () => {
    const suggestion = decide({ state: workedFor(600) });
    expect(suggestion?.type).toBe('distance-viewing-reset');
  });

  it('stays silent when monitoring is turned off', () => {
    expect(decide({ state: workedFor(60), settings: { monitoringEnabled: false } })).toBeNull();
  });

  it('stays silent while a suggestion is already waiting', () => {
    expect(decide({ state: workedFor(60), pendingIntervention })).toBeNull();
  });

  it('stays silent when the session is paused', () => {
    const paused = pauseSession(workedFor(60));
    expect(paused.ok).toBe(true);
    if (!paused.ok) return;
    expect(decide({ state: paused.value })).toBeNull();
  });
});

describe('intervention cooldown', () => {
  const elevated = workedFor(60);

  it('suppresses a second suggestion inside the cooldown window', () => {
    const now = new Date(START_TIME.getTime() + 50_000);
    expect(decide({ state: elevated, lastDeliveredAt: START_TIME.toISOString(), now })).toBeNull();
  });

  it('allows a suggestion once the cooldown has elapsed', () => {
    const now = new Date(START_TIME.getTime() + 100_000);
    expect(
      decide({ state: elevated, lastDeliveredAt: START_TIME.toISOString(), now }),
    ).not.toBeNull();
  });

  it('doubles the cooldown on minimal intensity', () => {
    const justPastStandard = new Date(START_TIME.getTime() + 100_000);
    expect(
      decide({
        state: elevated,
        settings: { interventionIntensity: 'minimal' },
        lastDeliveredAt: START_TIME.toISOString(),
        now: justPastStandard,
      }),
    ).toBeNull();
  });

  it('halves the cooldown on frequent intensity', () => {
    const halfway = new Date(START_TIME.getTime() + 50_000);
    expect(
      decide({
        state: elevated,
        settings: { interventionIntensity: 'frequent' },
        lastDeliveredAt: START_TIME.toISOString(),
        now: halfway,
      }),
    ).not.toBeNull();
  });

  it('does not block suggestions forever if a stored timestamp is unreadable', () => {
    expect(decide({ state: elevated, lastDeliveredAt: 'not-a-timestamp' })).not.toBeNull();
  });
});
