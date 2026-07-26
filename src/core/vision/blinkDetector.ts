/**
 * A blink detector as a pure state machine.
 *
 * It consumes a stream of openness samples and emits an event only on a
 * completed closure-and-reopening. It imports nothing, so the rules that decide
 * what counts as a blink are testable without a camera, a model, or a DOM.
 *
 * The thresholds live here rather than in the adapter because they *are* the
 * definition of a blink for this product, and they have to be inspectable.
 */

export interface BlinkThresholds {
  /** Openness at or above which an eye counts as closed. */
  closedAtOrAbove: number;
  /**
   * Openness at or below which an eye counts as open again. Deliberately lower
   * than `closedAtOrAbove`: the gap is hysteresis, so a signal sitting on one
   * value cannot oscillate into a stream of events.
   */
  openAtOrBelow: number;
  /** Shorter closures are noise, not blinks. */
  minimumClosureMs: number;
  /** Longer closures are sustained eye-closing, not blinks. */
  maximumClosureMs: number;
  /** No second blink may be emitted within this long after one is. */
  refractoryMs: number;
}

export const defaultBlinkThresholds: BlinkThresholds = {
  closedAtOrAbove: 0.5,
  openAtOrBelow: 0.35,
  minimumClosureMs: 60,
  maximumClosureMs: 500,
  refractoryMs: 120,
};

/** One observation from the landmark pipeline. */
export interface BlinkSample {
  timestampMs: number;
  /**
   * 0 = fully open, 1 = fully closed. Null when no usable face signal exists,
   * which is different from "eyes open" and must not be treated as a reading.
   */
  openness: number | null;
}

export type DetectorPhase = 'open' | 'closed' | 'signal-lost';

export interface BlinkDetectorState {
  phase: DetectorPhase;
  /** When the current closure began. Null unless `phase` is `closed`. */
  closureStartedMs: number | null;
  /** Timestamp of the last emitted blink, for the refractory rule. */
  lastBlinkAtMs: number | null;
  /** Completed blinks observed since this state was created. */
  blinkCount: number;
  /** The most recent openness reading, for diagnostics only. */
  lastOpenness: number | null;
}

export interface BlinkEvent {
  /** When the eye reopened. */
  atMs: number;
  /** How long the eye was closed. */
  durationMs: number;
}

export interface BlinkStep {
  state: BlinkDetectorState;
  /** Emitted only on a completed, plausible blink. */
  event: BlinkEvent | null;
  /**
   * Why a closure was discarded, when one was. Surfaced to the diagnostics
   * panel so a miscounting detector can be understood rather than guessed at.
   */
  rejected: 'too-short' | 'too-long' | 'refractory' | 'signal-lost' | null;
}

export function createBlinkDetectorState(): BlinkDetectorState {
  return {
    phase: 'open',
    closureStartedMs: null,
    lastBlinkAtMs: null,
    blinkCount: 0,
    lastOpenness: null,
  };
}

/**
 * Advances the detector by one sample.
 *
 * Losing the face discards any closure in progress. Completing it on
 * reacquisition would invent a blink for someone who simply walked away.
 */
export function applyBlinkSample(
  state: BlinkDetectorState,
  sample: BlinkSample,
  thresholds: BlinkThresholds = defaultBlinkThresholds,
): BlinkStep {
  if (sample.openness === null) {
    const wasClosing = state.phase === 'closed';
    return {
      state: {
        ...state,
        phase: 'signal-lost',
        closureStartedMs: null,
        lastOpenness: null,
      },
      event: null,
      rejected: wasClosing ? 'signal-lost' : null,
    };
  }

  const openness = sample.openness;

  // Reacquiring the face starts from a known state rather than resuming a
  // closure that may have ended while nobody was looking.
  if (state.phase === 'signal-lost') {
    return {
      state: {
        ...state,
        phase: openness >= thresholds.closedAtOrAbove ? 'closed' : 'open',
        closureStartedMs: openness >= thresholds.closedAtOrAbove ? sample.timestampMs : null,
        lastOpenness: openness,
      },
      event: null,
      rejected: null,
    };
  }

  if (state.phase === 'open') {
    if (openness >= thresholds.closedAtOrAbove) {
      return {
        state: {
          ...state,
          phase: 'closed',
          closureStartedMs: sample.timestampMs,
          lastOpenness: openness,
        },
        event: null,
        rejected: null,
      };
    }
    return { state: { ...state, lastOpenness: openness }, event: null, rejected: null };
  }

  // phase === 'closed'
  const closureStartedMs = state.closureStartedMs ?? sample.timestampMs;
  const closureMs = sample.timestampMs - closureStartedMs;

  if (openness > thresholds.openAtOrBelow) {
    // Still closed, or in the hysteresis band. A closure that has already run
    // past the maximum is abandoned in place, so holding the eyes shut cannot
    // emit a blink when they finally open.
    if (closureMs > thresholds.maximumClosureMs) {
      return {
        state: { ...state, phase: 'closed', closureStartedMs: null, lastOpenness: openness },
        event: null,
        rejected: state.closureStartedMs === null ? null : 'too-long',
      };
    }
    return { state: { ...state, lastOpenness: openness }, event: null, rejected: null };
  }

  // The eye has reopened. Decide whether that closure was a blink.
  const reopened: BlinkDetectorState = {
    ...state,
    phase: 'open',
    closureStartedMs: null,
    lastOpenness: openness,
  };

  if (state.closureStartedMs === null) {
    // The closure was already abandoned as too long.
    return { state: reopened, event: null, rejected: null };
  }
  if (closureMs < thresholds.minimumClosureMs) {
    return { state: reopened, event: null, rejected: 'too-short' };
  }
  if (closureMs > thresholds.maximumClosureMs) {
    return { state: reopened, event: null, rejected: 'too-long' };
  }
  if (
    state.lastBlinkAtMs !== null &&
    sample.timestampMs - state.lastBlinkAtMs < thresholds.refractoryMs
  ) {
    return { state: reopened, event: null, rejected: 'refractory' };
  }

  return {
    state: {
      ...reopened,
      lastBlinkAtMs: sample.timestampMs,
      blinkCount: state.blinkCount + 1,
    },
    event: { atMs: sample.timestampMs, durationMs: closureMs },
    rejected: null,
  };
}
