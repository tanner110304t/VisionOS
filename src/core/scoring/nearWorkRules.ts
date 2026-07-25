import type { ThresholdConfig } from '@shared/contracts/ipc';
import type { NearWorkLoadStatus } from '@shared/types/domain';
import { toIsoTimestamp } from '@core/domain/clock';
import type { SessionRuntimeState } from '@core/sessions/sessionState';

function formatMinutes(seconds: number): string {
  if (seconds < 60) {
    return `${String(Math.round(seconds))}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  return remainder === 0 ? `${String(minutes)}m` : `${String(minutes)}m ${String(remainder)}s`;
}

/**
 * A transparent, inspectable rule — not a validated model. Near-work load is a
 * function of one input: how long the user has worked without a qualifying
 * break. It is deliberately simple so it can be replaced wholesale once real
 * evidence exists, without any UI change.
 */
export function evaluateNearWorkLoad(
  state: SessionRuntimeState | null,
  thresholds: ThresholdConfig,
  now: Date,
): NearWorkLoadStatus {
  const updatedAt = toIsoTimestamp(now);

  if (state === null || state.session.status === 'ended') {
    return {
      category: 'near-work',
      state: 'unavailable',
      confidence: null,
      explanation: 'No monitoring session is running, so continuous near-work time is not tracked.',
      contributingSignals: [],
      isSimulated: false,
      updatedAt,
    };
  }

  if (state.session.status === 'paused') {
    return {
      category: 'near-work',
      state: 'unavailable',
      confidence: null,
      explanation: 'The session is paused. Nothing is being observed while paused.',
      contributingSignals: ['session status: paused'],
      isSimulated: false,
      updatedAt,
    };
  }

  const continuous = state.continuousNearWorkSeconds;
  const signals = [
    `continuous near-work time: ${formatMinutes(continuous)}`,
    `moderate threshold: ${formatMinutes(thresholds.nearWorkModerateAfterSeconds)}`,
    `elevated threshold: ${formatMinutes(thresholds.nearWorkElevatedAfterSeconds)}`,
    `breaks taken this session: ${String(state.session.meaningfulBreakCount)}`,
  ];

  if (continuous >= thresholds.nearWorkElevatedAfterSeconds) {
    return {
      category: 'near-work',
      state: 'elevated',
      confidence: 0.6,
      explanation:
        `You have worked ${formatMinutes(continuous)} without a break of at least ` +
        `${formatMinutes(thresholds.meaningfulBreakSeconds)}, which is past the ` +
        `${formatMinutes(thresholds.nearWorkElevatedAfterSeconds)} threshold.`,
      contributingSignals: signals,
      isSimulated: false,
      updatedAt,
    };
  }

  if (continuous >= thresholds.nearWorkModerateAfterSeconds) {
    return {
      category: 'near-work',
      state: 'moderate',
      confidence: 0.6,
      explanation:
        `You have worked ${formatMinutes(continuous)} without a break of at least ` +
        `${formatMinutes(thresholds.meaningfulBreakSeconds)}, which is past the ` +
        `${formatMinutes(thresholds.nearWorkModerateAfterSeconds)} threshold.`,
      contributingSignals: signals,
      isSimulated: false,
      updatedAt,
    };
  }

  return {
    category: 'near-work',
    state: 'low',
    confidence: 0.6,
    explanation:
      `Continuous near-work time is ${formatMinutes(continuous)}, below the ` +
      `${formatMinutes(thresholds.nearWorkModerateAfterSeconds)} threshold.`,
    contributingSignals: signals,
    isSimulated: false,
    updatedAt,
  };
}
