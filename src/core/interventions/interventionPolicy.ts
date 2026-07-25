import type { ThresholdConfig } from '@shared/contracts/ipc';
import type {
  Intervention,
  InterventionType,
  LoadStatuses,
  UserSettings,
} from '@shared/types/domain';
import type { SessionRuntimeState } from '@core/sessions/sessionState';

export interface InterventionSuggestion {
  type: InterventionType;
  /** Why this fired, in the same plain language shown to the user. */
  reason: string;
  suggestedDurationSeconds: number;
}

export interface InterventionDecisionInput {
  state: SessionRuntimeState;
  loads: LoadStatuses;
  settings: UserSettings;
  thresholds: ThresholdConfig;
  pendingIntervention: Intervention | null;
  /** ISO timestamp of the most recent delivery in this session, if any. */
  lastDeliveredAt: string | null;
  now: Date;
}

/**
 * Decides whether to suggest something right now. Implementations must be pure
 * so the decision is testable and explainable.
 */
export interface InterventionPolicy {
  readonly name: string;
  decide(input: InterventionDecisionInput): InterventionSuggestion | null;
}
