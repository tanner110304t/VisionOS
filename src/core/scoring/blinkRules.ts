import type { BlinkLoadStatus } from '@shared/types/domain';
import { toIsoTimestamp } from '@core/domain/clock';

/**
 * Blink Load remains `unavailable` even though blink data now exists.
 *
 * The raw observations are available and are shown as themselves — a count, a
 * rate, and the signal state — in the blink monitoring panel. What does not
 * exist is a defensible rule for turning them into a low/moderate/elevated
 * *load* category. Inventing thresholds for that before the detector has been
 * validated against real faces would dress an unvalidated guess as a finding,
 * which is exactly what this category is meant not to do.
 *
 * When such a rule is justified by evidence, this is the only function that
 * changes.
 */
export function evaluateBlinkLoad(now: Date): BlinkLoadStatus {
  return {
    category: 'blink',
    state: 'unavailable',
    confidence: null,
    explanation:
      'Blink activity is shown as a count and a rate in the blink monitoring panel. It is not ' +
      'summarised into a load level, because there is not yet a tested rule for what counts as ' +
      'low or elevated blinking for you.',
    contributingSignals: [],
    isSimulated: false,
    updatedAt: toIsoTimestamp(now),
  };
}
