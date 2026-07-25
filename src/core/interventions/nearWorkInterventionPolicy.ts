import { cooldownMultiplierFor } from '@core/domain/settings';
import { definitionFor } from '@core/interventions/catalog';
import type {
  InterventionDecisionInput,
  InterventionPolicy,
  InterventionSuggestion,
} from '@core/interventions/interventionPolicy';

/**
 * The only policy that can fire today. It reacts to a single observable signal —
 * uninterrupted near-work time — and suggests a distance-viewing reset.
 *
 * Every other intervention type in the catalog is gated behind sensors that do
 * not exist, so this policy deliberately never emits them.
 */
export class NearWorkInterventionPolicy implements InterventionPolicy {
  readonly name = 'near-work-distance-reset';

  decide(input: InterventionDecisionInput): InterventionSuggestion | null {
    if (!input.settings.monitoringEnabled) {
      return null;
    }
    if (input.state.session.status !== 'active') {
      return null;
    }
    // One suggestion at a time: stacking prompts is the opposite of nonintrusive.
    if (input.pendingIntervention !== null) {
      return null;
    }
    if (input.loads.nearWork.state !== 'elevated') {
      return null;
    }
    if (!this.cooldownElapsed(input)) {
      return null;
    }

    const definition = definitionFor('distance-viewing-reset');
    const continuousMinutes = Math.floor(input.state.continuousNearWorkSeconds / 60);

    return {
      type: definition.type,
      reason:
        continuousMinutes >= 1
          ? `You have been working for about ${String(continuousMinutes)} minute${
              continuousMinutes === 1 ? '' : 's'
            } without a break.`
          : 'You have been working without a break past the configured threshold.',
      suggestedDurationSeconds: input.thresholds.distanceViewingResetSeconds,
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
