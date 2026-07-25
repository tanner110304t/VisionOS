import type { BlinkLoadStatus } from '@shared/types/domain';
import { toIsoTimestamp } from '@core/domain/clock';

/**
 * Blink load requires camera-based sensing, which is not implemented. Rather
 * than invent a number, this always reports `unavailable` and says why. When a
 * `BlinkSensor` implementation exists, this is the only function that changes.
 */
export function evaluateBlinkLoad(now: Date): BlinkLoadStatus {
  return {
    category: 'blink',
    state: 'unavailable',
    confidence: null,
    explanation:
      'Blink load needs optional camera sensing, which is not available in this version. ' +
      'No blink data is being estimated or inferred.',
    contributingSignals: [],
    isSimulated: false,
    updatedAt: toIsoTimestamp(now),
  };
}
