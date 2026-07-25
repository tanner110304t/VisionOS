import type { ThresholdConfig } from '@shared/contracts/ipc';
import type { LoadStatuses } from '@shared/types/domain';
import type { SessionRuntimeState } from '@core/sessions/sessionState';
import { evaluateBlinkLoad } from '@core/scoring/blinkRules';
import { evaluateErgonomicLoad } from '@core/scoring/ergonomicRules';
import { evaluateNearWorkLoad } from '@core/scoring/nearWorkRules';

export interface LoadEvaluationInput {
  state: SessionRuntimeState | null;
  thresholds: ThresholdConfig;
  mockSensorsEnabled: boolean;
  now: Date;
}

/**
 * The three categories are evaluated independently and never merged. There is
 * deliberately no composite score.
 */
export function evaluateLoads(input: LoadEvaluationInput): LoadStatuses {
  return {
    blink: evaluateBlinkLoad(input.now),
    nearWork: evaluateNearWorkLoad(input.state, input.thresholds, input.now),
    ergonomic: evaluateErgonomicLoad({
      state: input.state,
      mockSensorsEnabled: input.mockSensorsEnabled,
      now: input.now,
    }),
  };
}

export { evaluateBlinkLoad, evaluateErgonomicLoad, evaluateNearWorkLoad };
