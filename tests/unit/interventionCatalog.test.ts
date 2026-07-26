import { describe, expect, it } from 'vitest';
import type { InterventionType } from '@shared/types/domain';
import { implementedInterventionTypes, interventionCatalog } from '@core/interventions/catalog';
import { NearWorkInterventionPolicy } from '@core/interventions/nearWorkInterventionPolicy';
import { defaultUserSettings } from '@core/domain/settings';
import { evaluateLoads } from '@core/scoring';
import { applyTick, startSession, type SessionRuntimeState } from '@core/sessions/sessionState';
import { START_TIME, testThresholds } from '../support/fixtures';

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
  it('marks exactly one type as implemented', () => {
    expect(implementedInterventionTypes()).toEqual(['distance-viewing-reset']);
  });

  it('does not claim the movement break is implemented, since nothing delivers it', () => {
    expect(interventionCatalog['short-movement-break'].implemented).toBe(false);
  });

  it('marks every camera-dependent suggestion as not implemented', () => {
    const cameraDependent: InterventionType[] = [
      'voluntary-blink-reset',
      'viewing-distance-correction',
      'posture-reset',
      'display-legibility-suggestion',
    ];
    for (const type of cameraDependent) {
      expect(interventionCatalog[type].implemented).toBe(false);
    }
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
      now: START_TIME,
    });

    expect(suggestion).not.toBeNull();
    expect(implementedInterventionTypes()).toContain(suggestion?.type);
  });
});
