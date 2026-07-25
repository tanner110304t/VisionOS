import type { ErgonomicLoadStatus } from '@shared/types/domain';
import { toIsoTimestamp } from '@core/domain/clock';
import type { SessionRuntimeState } from '@core/sessions/sessionState';

export interface ErgonomicEvaluationInput {
  state: SessionRuntimeState | null;
  /** True only when a developer explicitly enables the mock sensor profile. */
  mockSensorsEnabled: boolean;
  now: Date;
}

/**
 * Ergonomic load depends on viewing distance and head pose, which need sensors
 * that do not exist yet. It reports `unavailable` unless mock sensors are
 * explicitly enabled for development, and any mock output is flagged with
 * `isSimulated` so the UI can label it as fake.
 */
export function evaluateErgonomicLoad(input: ErgonomicEvaluationInput): ErgonomicLoadStatus {
  const updatedAt = toIsoTimestamp(input.now);

  if (!input.mockSensorsEnabled) {
    return {
      category: 'ergonomic',
      state: 'unavailable',
      confidence: null,
      explanation:
        'Ergonomic load needs viewing-distance and head-pose sensing, which is not available ' +
        'in this version. No posture or distance data is being estimated.',
      contributingSignals: [],
      isSimulated: false,
      updatedAt,
    };
  }

  if (input.state?.session.status !== 'active') {
    return {
      category: 'ergonomic',
      state: 'unavailable',
      confidence: null,
      explanation: 'Mock ergonomic sensing is enabled, but no session is currently active.',
      contributingSignals: ['mock sensor profile: enabled'],
      isSimulated: true,
      updatedAt,
    };
  }

  // Deterministic development stand-in: drifts upward with uninterrupted work so
  // the UI has something to render. It measures nothing about the real user.
  const continuous = input.state.continuousNearWorkSeconds;
  const simulatedState = continuous >= 90 ? 'elevated' : continuous >= 45 ? 'moderate' : 'low';

  return {
    category: 'ergonomic',
    state: simulatedState,
    confidence: 0.2,
    explanation:
      'Simulated development value derived from session duration only. ' +
      'It is not based on any camera, distance, or posture measurement.',
    contributingSignals: [
      'mock sensor profile: enabled',
      `continuous near-work seconds: ${String(continuous)}`,
    ],
    isSimulated: true,
    updatedAt,
  };
}
