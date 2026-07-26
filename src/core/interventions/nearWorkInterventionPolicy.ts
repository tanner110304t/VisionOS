import { cooldownMultiplierFor } from '@core/domain/settings';
import { definitionFor } from '@core/interventions/catalog';
import type {
  InterventionDecisionInput,
  InterventionPolicy,
  InterventionSuggestion,
} from '@core/interventions/interventionPolicy';

/**
 * Blink-rate floor below which a blink reset is suggested.
 *
 * Chosen as a conservative, widely quoted comfort figure for screen work, not
 * as a clinical cut-off. It exists in one place so it can be revised, and the
 * user is always told the number that produced the suggestion.
 */
export const LOW_BLINK_RATE_PER_MINUTE = 8;

/** Valid observation required before the blink rule may fire at all. */
export const BLINK_RULE_MINIMUM_OBSERVATION_SECONDS = 120;

/** A gap this long without a detected blink is worth mentioning. */
export const LONG_GAP_WITHOUT_BLINK_SECONDS = 30;

/**
 * The rules that decide when to suggest something.
 *
 * Two independent inputs: uninterrupted working time, which needs no camera,
 * and blink activity, which does. When the camera is unavailable the blink
 * rules simply stand down and the time-based ones carry the product — the
 * degraded mode is the same code path, not a special case.
 *
 * Rules are evaluated in priority order and at most one suggestion is produced,
 * because stacking prompts is the opposite of nonintrusive.
 */
export class NearWorkInterventionPolicy implements InterventionPolicy {
  readonly name = 'near-work-and-blink';

  decide(input: InterventionDecisionInput): InterventionSuggestion | null {
    if (!input.settings.monitoringEnabled) {
      return null;
    }
    if (input.state.session.status !== 'active') {
      return null;
    }
    // One suggestion at a time.
    if (input.pendingIntervention !== null) {
      return null;
    }
    if (!this.cooldownElapsed(input)) {
      return null;
    }

    return (
      this.longWorkStretch(input) ?? this.lowBlinkActivity(input) ?? this.longGapWithoutBlink(input)
    );
  }

  /**
   * The oldest and most reliable rule: time at the screen without a break. It
   * needs no camera, so it is what keeps the product useful in degraded mode.
   */
  private longWorkStretch(input: InterventionDecisionInput): InterventionSuggestion | null {
    if (input.loads.nearWork.state !== 'elevated') {
      return null;
    }
    const minutes = Math.floor(input.state.continuousNearWorkSeconds / 60);
    const definition = definitionFor('distance-viewing-reset');

    return {
      type: definition.type,
      trigger: 'continuous-near-work',
      reason:
        minutes >= 1
          ? `You have worked for about ${String(minutes)} minute${minutes === 1 ? '' : 's'} without a break.`
          : 'You have been working without a break past the configured threshold.',
      suggestedDurationSeconds: input.thresholds.distanceViewingResetSeconds,
    };
  }

  /**
   * Fires only on a rate the pipeline actually vouches for. A null rate means
   * "not observed" — no camera, no face, or too little valid observation — and
   * must never be read as low blinking.
   */
  private lowBlinkActivity(input: InterventionDecisionInput): InterventionSuggestion | null {
    const { blinksPerMinute, validObservationSeconds } = input.blink;
    if (blinksPerMinute === null) {
      return null;
    }
    if (validObservationSeconds < BLINK_RULE_MINIMUM_OBSERVATION_SECONDS) {
      return null;
    }
    if (blinksPerMinute >= LOW_BLINK_RATE_PER_MINUTE) {
      return null;
    }

    const observedMinutes = Math.floor(validObservationSeconds / 60);
    const definition = definitionFor('voluntary-blink-reset');

    return {
      type: definition.type,
      trigger: 'low-blink-activity',
      reason:
        `Around ${String(blinksPerMinute)} blinks per minute were observed over ` +
        `${String(observedMinutes)} minutes of clear view of your face, which is below the ` +
        `${String(LOW_BLINK_RATE_PER_MINUTE)} per minute this reminder is set to.`,
      suggestedDurationSeconds: definition.defaultDurationSeconds,
    };
  }

  private longGapWithoutBlink(input: InterventionDecisionInput): InterventionSuggestion | null {
    const { secondsSinceLastBlink, blinksPerMinute } = input.blink;
    // Requires a trustworthy rate as well, so this cannot fire off a stale or
    // unvalidated signal.
    if (secondsSinceLastBlink === null || blinksPerMinute === null) {
      return null;
    }
    if (secondsSinceLastBlink < LONG_GAP_WITHOUT_BLINK_SECONDS) {
      return null;
    }

    const definition = definitionFor('voluntary-blink-reset');
    return {
      type: definition.type,
      trigger: 'long-time-since-blink',
      reason: `No blink has been detected for about ${String(secondsSinceLastBlink)} seconds.`,
      suggestedDurationSeconds: definition.defaultDurationSeconds,
    };
  }

  private cooldownElapsed(input: InterventionDecisionInput): boolean {
    if (input.lastDeliveredAt === null) {
      return true;
    }
    const lastDelivered = Date.parse(input.lastDeliveredAt);
    if (Number.isNaN(lastDelivered)) {
      // A stored timestamp we cannot read should not permanently block
      // suggestions, but it is a real problem, so allow and let the caller log.
      return true;
    }
    const elapsedSeconds = (input.now.getTime() - lastDelivered) / 1000;
    const requiredSeconds =
      input.thresholds.interventionCooldownSeconds * cooldownMultiplierFor(input.settings);
    return elapsedSeconds >= requiredSeconds;
  }
}
