import type { InterventionTrigger, InterventionType, UserSettings } from '@shared/types/domain';
import { cooldownMultiplierFor } from '@core/domain/settings';
import { definitionFor } from '@core/interventions/catalog';
import type {
  InterventionDecisionInput,
  InterventionPolicy,
  InterventionSuggestion,
} from '@core/interventions/interventionPolicy';
import {
  assessRecovery,
  decisiveFactors,
  type RecoveryAssessment,
  type RecoveryFactorCode,
} from '@core/recovery/recoveryState';

/**
 * Decides whether to interrupt, and with what.
 *
 * ## What is adaptive about it
 *
 * Not the thresholds — those are in `recoveryState.ts` and are deterministic.
 * What adapts is the *willingness to interrupt*: a user who dismisses
 * suggestions gets fewer of them, a user in quiet hours gets none, and a user
 * who has already been interrupted twice this hour is left alone regardless of
 * what the signals say.
 *
 * That ordering is deliberate. The failure mode of a product like this is not
 * missing an intervention; it is becoming something the user mutes. Every rule
 * below is a reason *not* to interrupt, and the suggestion is what survives
 * them.
 *
 * ## Explainability is a hard requirement
 *
 * Every suggestion carries the sentence that justifies it, composed from the
 * factors that actually crossed a threshold. If a suggestion cannot say why it
 * fired, it does not fire. That is enforced structurally: the reason comes from
 * the `RecoveryAssessment`, so there is no path that produces a prompt without
 * one.
 *
 * Pure: no clock beyond the `now` passed in, no storage, no side effects.
 */

export interface InterruptionContext {
  /** The user has asked not to be interrupted right now. */
  focusModeActive: boolean;
  /** Suggestions delivered within the last hour, however they were answered. */
  interventionsInLastHour: number;
  /**
   * Consecutive dismissals immediately preceding now, across sessions.
   *
   * The dismissal-learning signal. Reset by any completion, because a user who
   * acts on a suggestion has told us the prompts are landing again.
   */
  consecutiveDismissals: number;
  /** Local minutes past midnight, for the quiet-hours comparison. */
  localMinuteOfDay: number;
  /**
   * Seconds since a recovery was last completed, whoever asked for it, or null
   * if none has been.
   *
   * Separate from `secondsSinceLastDelivery` because they answer different
   * questions. That one is "how long since we spoke?"; this is "how long since
   * they rested?" — and a user who requested a rescue and completed it has
   * rested without the product having spoken at all.
   */
  secondsSinceRecoveryCompleted: number | null;
}

export interface AdaptiveDecisionInput {
  recovery: RecoveryAssessment;
  settings: UserSettings;
  context: InterruptionContext;
  /** True while a suggestion is already on screen. */
  hasPendingIntervention: boolean;
  /** Seconds since the last delivery in this session, or null if none. */
  secondsSinceLastDelivery: number | null;
  /** Base cooldown before intensity scaling. */
  baseCooldownSeconds: number;
  /** Duration to request for a distance-viewing reset. */
  distanceViewingSeconds: number;
}

/** Why nothing was suggested. Recorded so silence is explainable too. */
export type SuppressionReason =
  | 'monitoring-disabled'
  | 'state-does-not-warrant'
  | 'already-pending'
  | 'quiet-hours'
  | 'focus-mode'
  | 'hourly-limit-reached'
  /** A recovery was completed moments ago, so there is nothing to suggest. */
  | 'recent-recovery-completed'
  | 'cooldown-active';

export interface AdaptiveDecision {
  suggestion: InterventionSuggestion | null;
  suppressedBy: SuppressionReason | null;
}

export interface AdaptiveThresholds {
  /** Ceiling on how far dismissals may stretch the cooldown. */
  maximumDismissalBackoff: number;
  /** Each consecutive dismissal multiplies the cooldown by this. */
  dismissalBackoffFactor: number;
  /**
   * Quiet period after a completed recovery, before an automatic suggestion may
   * follow it.
   *
   * Short by design. It is not a second cooldown — the ordinary one still
   * applies on top — it closes the specific hole where a user completes a
   * rescue they asked for and is immediately told to take a break. Five minutes
   * is comfortably longer than any recovery this product offers and half the
   * default cooldown, so it can never be the binding constraint for the
   * automatic path on its own.
   */
  postRecoveryQuietSeconds: number;
}

export const defaultAdaptiveThresholds: AdaptiveThresholds = {
  // Four consecutive dismissals take the cooldown to its ceiling. Beyond that
  // the answer is not a longer wait, it is that the user does not want this
  // intervention — which is what the per-type opt-out in settings is for.
  maximumDismissalBackoff: 4,
  dismissalBackoffFactor: 1.5,
  postRecoveryQuietSeconds: 5 * 60,
};

/**
 * Maps the reason recovery is recommended to the action most likely to address
 * it.
 *
 * One factor, one action, chosen explicitly rather than by score. A table is
 * reviewable; a ranking function that happens to select this action today is
 * not, and this is the part of the product a clinician would want to read.
 */
const ACTION_FOR_FACTOR: Readonly<Record<RecoveryFactorCode, InterventionType>> = {
  'continuous-near-work': 'distance-viewing-reset',
  'blink-completeness-declining': 'voluntary-blink-reset',
  'long-time-since-blink': 'voluntary-blink-reset',
  'blink-rate-below-personal-baseline': 'voluntary-blink-reset',
  // A user reporting discomfort gets the fuller reset rather than a blink cue,
  // because they have told us something a blink prompt does not address.
  'recent-symptom-report': 'distance-viewing-reset',
  'repeated-unresolved-recommendations': 'distance-viewing-reset',
};

const TRIGGER_FOR_FACTOR: Readonly<Record<RecoveryFactorCode, InterventionTrigger>> = {
  'continuous-near-work': 'continuous-near-work',
  'blink-completeness-declining': 'blink-completeness-declining',
  'long-time-since-blink': 'long-time-since-blink',
  'blink-rate-below-personal-baseline': 'low-blink-activity',
  'recent-symptom-report': 'recent-symptom-report',
  'repeated-unresolved-recommendations': 'persistent-pattern',
};

export function decideAdaptively(
  input: AdaptiveDecisionInput,
  thresholds: AdaptiveThresholds = defaultAdaptiveThresholds,
): AdaptiveDecision {
  const suppressed = firstSuppression(input, thresholds);
  if (suppressed !== null) {
    return { suggestion: null, suppressedBy: suppressed };
  }

  // The strongest factor that both contributed and is allowed to. Experimental
  // signals are excluded by `decisiveFactors`, so an unvalidated classifier can
  // never be the stated cause of an interruption; the persistence factor
  // carries no weight, so it can never be the thing being addressed.
  const leading = decisiveFactors(input.recovery)[0];
  if (leading === undefined) {
    return { suggestion: null, suppressedBy: 'state-does-not-warrant' };
  }

  const type = ACTION_FOR_FACTOR[leading.code];
  const definition = definitionFor(type);

  return {
    suggestion: {
      type,
      trigger: TRIGGER_FOR_FACTOR[leading.code],
      // The assessment's own sentence, so what fired and what is shown can
      // never disagree.
      reason: input.recovery.explanation,
      suggestedDurationSeconds:
        type === 'distance-viewing-reset'
          ? input.distanceViewingSeconds
          : definition.defaultDurationSeconds,
    },
    suppressedBy: null,
  };
}

/**
 * The reasons not to interrupt, in the order they should be checked.
 *
 * Cheapest and most absolute first: a user who turned monitoring off is not
 * asked anything, and a state that does not warrant an interruption is not
 * weighed against quiet hours. The user's explicit preferences outrank the
 * signals throughout.
 */
function firstSuppression(
  input: AdaptiveDecisionInput,
  thresholds: AdaptiveThresholds,
): SuppressionReason | null {
  if (!input.settings.monitoringEnabled) {
    return 'monitoring-disabled';
  }
  if (input.hasPendingIntervention) {
    return 'already-pending';
  }
  const { state } = input.recovery;
  if (state !== 'recovery-recommended' && state !== 'persistent-pattern') {
    return 'state-does-not-warrant';
  }
  if (isWithinQuietHours(input.settings, input.context.localMinuteOfDay)) {
    return 'quiet-hours';
  }
  if (input.context.focusModeActive) {
    return 'focus-mode';
  }
  if (input.context.interventionsInLastHour >= input.settings.maximumInterventionsPerHour) {
    return 'hourly-limit-reached';
  }
  // Checked before the cooldown so the reason reported is the true one: a user
  // who has just finished a break is not waiting on a cooldown, they have
  // already done the thing that would have been suggested.
  const sinceRecovery = input.context.secondsSinceRecoveryCompleted;
  if (sinceRecovery !== null && sinceRecovery < thresholds.postRecoveryQuietSeconds) {
    return 'recent-recovery-completed';
  }
  if (!cooldownElapsed(input, thresholds)) {
    return 'cooldown-active';
  }
  return null;
}

/**
 * Quiet hours, handling the ordinary case of a window that crosses midnight.
 *
 * Equal start and end means a zero-length window rather than a whole day: a
 * user who has not configured this should never be silenced by it, and the
 * failure that silences the product entirely is far worse than one that does
 * not silence it at all.
 */
export function isWithinQuietHours(settings: UserSettings, localMinuteOfDay: number): boolean {
  if (!settings.quietHoursEnabled) {
    return false;
  }
  const { quietHoursStartMinute: start, quietHoursEndMinute: end } = settings;
  if (start === end) {
    return false;
  }
  return start < end
    ? localMinuteOfDay >= start && localMinuteOfDay < end
    : localMinuteOfDay >= start || localMinuteOfDay < end;
}

function cooldownElapsed(input: AdaptiveDecisionInput, thresholds: AdaptiveThresholds): boolean {
  if (input.secondsSinceLastDelivery === null) {
    return true;
  }
  return input.secondsSinceLastDelivery >= requiredCooldownSeconds(input, thresholds);
}

/**
 * The wait before the next suggestion: the configured cooldown, scaled by the
 * user's chosen intensity, then stretched by any run of dismissals.
 *
 * Exported because it is worth being able to show. "You will not be interrupted
 * for another twenty minutes" is a more useful thing to tell someone who just
 * dismissed three prompts than silence they cannot account for.
 */
export function requiredCooldownSeconds(
  input: AdaptiveDecisionInput,
  thresholds: AdaptiveThresholds = defaultAdaptiveThresholds,
): number {
  const dismissals = Math.min(
    Math.max(input.context.consecutiveDismissals, 0),
    thresholds.maximumDismissalBackoff,
  );
  const backoff = Math.pow(thresholds.dismissalBackoffFactor, dismissals);
  return Math.round(input.baseCooldownSeconds * cooldownMultiplierFor(input.settings) * backoff);
}

/* ------------------------------------------------- the production seam */

/**
 * The adaptive engine as an `InterventionPolicy`, so it can replace the legacy
 * one at the existing dependency-injection seam rather than by rewriting the
 * service's decision path.
 *
 * This class is the only thing that turns the pure pieces into a production
 * decision. It exists because the two halves are worth keeping pure — the
 * assessment has no clock and no storage, the suppression rules have no
 * knowledge of sessions — and something has to join them.
 *
 * The `MonitoringService` supplies `input.adaptive`; everything else is read
 * from the same decision input the legacy policy received.
 */
export class AdaptiveInterventionPolicy implements InterventionPolicy {
  readonly name = 'adaptive-recovery';

  constructor(private readonly thresholds: AdaptiveThresholds = defaultAdaptiveThresholds) {}

  /**
   * The assessment behind the most recent decision, for the snapshot.
   *
   * Deliberately a cache of the last computed value rather than a second
   * evaluation: the state the user is shown must be the state that was actually
   * decided on, or the interface will eventually explain a suggestion that a
   * differently-timed evaluation never produced.
   */
  private lastAssessment: RecoveryAssessment | null = null;

  decide(input: InterventionDecisionInput): InterventionSuggestion | null {
    return this.evaluate(input).suggestion;
  }

  /** The full decision, including why nothing was suggested. */
  evaluate(input: InterventionDecisionInput): AdaptiveDecision {
    const recovery = assessRecovery({
      sessionActive: input.state.session.status === 'active',
      continuousNearWorkSeconds: input.state.continuousNearWorkSeconds,
      calibration: input.adaptive.calibration,
      completeBlinkShare: input.adaptive.completeBlinkShare,
      personalCompleteBlinkShare: input.adaptive.personalCompleteBlinkShare,
      secondsSinceLastBlink: input.blink.secondsSinceLastBlink,
      blinksPerMinute: input.blink.blinksPerMinute,
      // The user's own rate is not modelled yet, so the rate factor stands down
      // rather than comparing them against a population figure this product
      // does not have and would not be entitled to use.
      personalBlinksPerMinute: null,
      recentReportedDiscomfort: input.adaptive.recentReportedDiscomfort,
      unresolvedRecommendations: input.adaptive.unresolvedRecommendations,
    });
    this.lastAssessment = recovery;

    return decideAdaptively(
      {
        recovery,
        settings: input.settings,
        context: {
          focusModeActive: input.adaptive.focusModeActive,
          interventionsInLastHour: input.adaptive.interventionsInLastHour,
          consecutiveDismissals: input.adaptive.consecutiveDismissals,
          localMinuteOfDay: input.adaptive.localMinuteOfDay,
          secondsSinceRecoveryCompleted: input.adaptive.secondsSinceRecoveryCompleted,
        },
        hasPendingIntervention: input.pendingIntervention !== null,
        secondsSinceLastDelivery: secondsSince(input.lastDeliveredAt, input.now),
        baseCooldownSeconds: input.thresholds.interventionCooldownSeconds,
        distanceViewingSeconds: input.thresholds.distanceViewingResetSeconds,
      },
      this.thresholds,
    );
  }

  /** The assessment behind the last decision, for the snapshot. */
  currentAssessment(): RecoveryAssessment | null {
    return this.lastAssessment;
  }
}

/**
 * Seconds since an ISO timestamp, or null when there is none.
 *
 * An unparseable stored timestamp returns null — "no known last delivery" — so
 * a corrupt value relaxes the cooldown rather than blocking suggestions for
 * ever. Getting one extra prompt is a smaller failure than a product that goes
 * permanently silent for a reason the user cannot see.
 */
function secondsSince(isoTimestamp: string | null, now: Date): number | null {
  if (isoTimestamp === null) {
    return null;
  }
  const parsed = Date.parse(isoTimestamp);
  if (Number.isNaN(parsed)) {
    return null;
  }
  return (now.getTime() - parsed) / 1000;
}
