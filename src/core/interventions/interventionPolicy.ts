import type { ThresholdConfig } from '@shared/contracts/ipc';
import type {
  Intervention,
  InterventionTrigger,
  InterventionType,
  LoadStatuses,
  UserSettings,
} from '@shared/types/domain';
import type { CalibrationStatus } from '@core/vision/calibrationState';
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

/**
 * The live facts the adaptive policy needs that no other input carries.
 *
 * Owned and computed by `MonitoringService`, because every one of them is a
 * property of the running application rather than of the session: how often the
 * user has already been interrupted, whether they have been dismissing prompts,
 * what the detector currently knows about their eyes, and what time it is where
 * they are.
 *
 * Present on the shared input rather than a separate parameter so that both
 * policies receive the same object and the seam stays a single interface. The
 * legacy policy ignores it.
 */
export interface AdaptiveContext {
  /** What the estimator knows about this user's open eye right now. */
  calibration: CalibrationStatus;
  /** Share of recent closures classified complete, or null when withheld. */
  completeBlinkShare: number | null;
  /** This user's own established share, once one exists. */
  personalCompleteBlinkShare: number | null;
  /** Highest discomfort reported recently, 0–10, or null if none. */
  recentReportedDiscomfort: number | null;
  /** Suggestions delivered in the last hour, however they were answered. */
  interventionsInLastHour: number;
  /** Consecutive dismissals immediately preceding now. Reset by a completion. */
  consecutiveDismissals: number;
  /** Recent recommendations that were dismissed or completed without recovery. */
  unresolvedRecommendations: number;
  /**
   * Seconds since a recovery was last completed, whoever asked for it, or null
   * if none has been. Suppresses re-prompting someone who has just taken a
   * break.
   */
  secondsSinceRecoveryCompleted: number | null;
  /** Local minutes past midnight, for the quiet-hours comparison. */
  localMinuteOfDay: number;
  /** The user has asked not to be interrupted right now. */
  focusModeActive: boolean;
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
  /** Live application facts the adaptive policy reads. */
  adaptive: AdaptiveContext;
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
