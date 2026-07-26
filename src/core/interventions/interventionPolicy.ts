import type { ThresholdConfig } from '@shared/contracts/ipc';
import type {
  Intervention,
  InterventionTrigger,
  InterventionType,
  LoadStatuses,
  UserSettings,
} from '@shared/types/domain';
import type { SessionRuntimeState } from '@core/sessions/sessionState';

export interface InterventionSuggestion {
  type: InterventionType;
  /** Why this fired, in the same plain language shown to the user. */
  reason: string;
  /** The same cause as a code, so history can be reviewed without parsing prose. */
  trigger: InterventionTrigger;
  suggestedDurationSeconds: number;
}

/**
 * What the camera pipeline currently supports, if anything.
 *
 * `blinksPerMinute` is null whenever the rate is not trustworthy — no camera,
 * no face, or too little valid observation. A rule must treat null as "do not
 * know", never as "low", or absence would masquerade as a finding.
 */
export interface BlinkSignal {
  blinksPerMinute: number | null;
  secondsSinceLastBlink: number | null;
  validObservationSeconds: number;
}

export interface InterventionDecisionInput {
  state: SessionRuntimeState;
  loads: LoadStatuses;
  settings: UserSettings;
  thresholds: ThresholdConfig;
  pendingIntervention: Intervention | null;
  /** ISO timestamp of the most recent delivery in this session, if any. */
  lastDeliveredAt: string | null;
  /** Camera-derived signal, or nulls when nothing trustworthy is available. */
  blink: BlinkSignal;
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
