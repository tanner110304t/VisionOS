import { describe, expect, it } from 'vitest';
import type { InterventionType } from '@shared/types/domain';
import { implementedInterventionTypes, interventionCatalog } from '@core/interventions/catalog';
import { NearWorkInterventionPolicy } from '@core/interventions/nearWorkInterventionPolicy';
import { defaultUserSettings } from '@core/domain/settings';
import { evaluateLoads } from '@core/scoring';
import { applyTick, startSession, type SessionRuntimeState } from '@core/sessions/sessionState';
import { makeAdaptiveContext, START_TIME, testThresholds } from '../support/fixtures';

function workedFor(seconds: number): SessionRuntimeState {
  let state = startSession({ id: 'session-1', startedAt: START_TIME });
  for (let elapsed = 0; elapsed < seconds; elapsed += 1) {
    state = applyTick(state, { deltaSeconds: 1, systemIdleSeconds: 0 }, testThresholds);
  }
  return state;
}

/**
 * The catalog's `implemented` flag is a claim about the product. It must match
 * what a policy can actually deliver, or the application overstates itself.
 */
describe('the catalog only claims what a policy can deliver', () => {
  it('marks the blink reset implemented now that blink activity is observed', () => {
    expect(interventionCatalog['voluntary-blink-reset'].implemented).toBe(true);
  });

  it('still marks suggestions with no supporting sensor as not implemented', () => {
    const unsupported: InterventionType[] = ['posture-reset', 'display-legibility-suggestion'];
    for (const type of unsupported) {
      expect(interventionCatalog[type].implemented).toBe(false);
    }
  });

  it('does not claim to measure physical viewing distance', () => {
    // The suggestion is educational; implying a measurement would be a claim
    // the product cannot support.
    expect(interventionCatalog['viewing-distance-correction'].instruction).toContain(
      'Nothing here measures your actual distance',
    );
  });

  it('only ever emits a type the catalog marks as implemented', () => {
    const policy = new NearWorkInterventionPolicy();
    const state = workedFor(600);

    const suggestion = policy.decide({
      state,
      loads: evaluateLoads({
        state,
        thresholds: testThresholds,
        mockSensorsEnabled: false,
        now: START_TIME,
      }),
      settings: defaultUserSettings,
      thresholds: testThresholds,
      pendingIntervention: null,
      lastDeliveredAt: null,
      adaptive: makeAdaptiveContext(),
      blink: { blinksPerMinute: null, secondsSinceLastBlink: null, validObservationSeconds: 0 },
      now: START_TIME,
    });

    expect(suggestion).not.toBeNull();
    expect(implementedInterventionTypes()).toContain(suggestion?.type);
  });
});
