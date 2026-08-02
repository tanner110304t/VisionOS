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
  /**
   * Consecutive samples an eye must be scored closed for before the closure is
   * believable.
   *
   * A duration bound alone does not filter anything the sampler cannot resolve.
   * At the pipeline's 15 Hz a single sample already spans about 67 ms, which
   * clears `minimumClosureMs` on its own — so one spurious reading, of the kind
   * a fast head turn or a momentarily mis-scored frame produces, was enough to
   * be counted as a blink. A real closure is 100–150 ms and always spans
   * several samples, so requiring more than one costs nothing real and removes
   * the whole class of single-frame artefacts.
   */
  minimumClosedSamples: number;
  /** Longer closures are sustained eye-closing, not blinks. */
  maximumClosureMs: number;
  /** No second blink may be emitted within this long after one is. */
  refractoryMs: number;
}

export const defaultBlinkThresholds: BlinkThresholds = {
  closedAtOrAbove: 0.5,
  openAtOrBelow: 0.35,
  minimumClosureMs: 60,
  minimumClosedSamples: 2,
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

/**
 * `sustained` is a closure that has already run past `maximumClosureMs` and can
 * therefore never become a blink. It is a phase of its own rather than a flag on
 * `closed` so that the diagnostics can say which of the two is happening. That
 * distinction is not cosmetic: a detector wedged in a closure it will never
 * emit from looks exactly like a working detector watching someone who is not
 * blinking, and telling those apart is the whole difficulty of debugging a
 * count that reads zero.
 */
export type DetectorPhase = 'open' | 'closed' | 'sustained' | 'signal-lost';

export interface BlinkDetectorState {
  phase: DetectorPhase;
  /** When the current closure began. Null unless `phase` is `closed`. */
  closureStartedMs: number | null;
  /** Consecutive samples scored closed in the current closure. */
  closedSampleCount: number;
  /**
   * Deepest openness seen during the closure in progress, zero when none is.
   *
   * Tracked because *how far* the lid travelled is what separates a full blink
   * from a partial one, and the duration bounds above cannot see it: a
   * shallow flutter and a proper blink can last exactly as long. The detector
   * only carries the number; deciding what it means is
   * `blinkClassification.ts`, which has the signal quality this does not.
   */
  peakOpenness: number;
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
  /** Deepest openness reached, relative to this user's own open baseline. */
  peakOpenness: number;
  /** Samples the eye was scored closed for, so depth can be weighted by evidence. */
  closedSampleCount: number;
}

export interface BlinkStep {
  state: BlinkDetectorState;
  /** Emitted only on a completed, plausible blink. */
  event: BlinkEvent | null;
  /**
   * Why a closure was discarded, when one was. Surfaced to the diagnostics
   * panel so a miscounting detector can be understood rather than guessed at.
   */
  rejected:
    | 'too-short'
    | 'too-few-samples'
    | 'too-long'
    | 'refractory'
    | 'signal-lost'
    | 'unattributable'
    | null;
}

export function createBlinkDetectorState(): BlinkDetectorState {
  return {
    phase: 'open',
    closureStartedMs: null,
    closedSampleCount: 0,
    peakOpenness: 0,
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
        closedSampleCount: 0,
        peakOpenness: 0,
        lastOpenness: null,
      },
      event: null,
      rejected: wasClosing ? 'signal-lost' : null,
    };
  }

  const openness = sample.openness;

  // A closure already abandoned as too long cannot produce an event, so leaving
  // this phase needs no hysteresis — the band exists to stop chatter around the
  // emission boundary, and there is nothing to emit here. Re-arming as soon as
  // the eye is no longer scored closed is what stops a raised resting value
  // from wedging the detector shut indefinitely.
  if (state.phase === 'sustained') {
    if (openness < thresholds.closedAtOrAbove) {
      return {
        state: {
          ...state,
          phase: 'open',
          closureStartedMs: null,
          closedSampleCount: 0,
          peakOpenness: 0,
          lastOpenness: openness,
        },
        event: null,
        rejected: null,
      };
    }
    return { state: { ...state, lastOpenness: openness }, event: null, rejected: null };
  }

  // Reacquiring the face starts from a known state rather than resuming a
  // closure that may have ended while nobody was looking.
  //
  // Coming back to an eye that already reads closed is the delicate case, and it
  // used to start a fresh closure with the current timestamp — so an eye that
  // reopened shortly afterwards produced a blink measured from a moment we did
  // not observe. That is how a fast head turn or a glance across the room became
  // a count: the signal degraded, and the first frame after it happened to catch
  // a lowered lid. We never saw the eye close, so we cannot attest that it did.
  // `sustained` is the right home for it — closed, unable to emit, and re-armed
  // as soon as the eye opens, so the next genuine cycle counts normally.
  if (state.phase === 'signal-lost') {
    const reacquiredClosed = openness >= thresholds.closedAtOrAbove;
    return {
      state: {
        ...state,
        phase: reacquiredClosed ? 'sustained' : 'open',
        closureStartedMs: null,
        closedSampleCount: 0,
        peakOpenness: 0,
        lastOpenness: openness,
      },
      event: null,
      rejected: reacquiredClosed ? 'unattributable' : null,
    };
  }

  if (state.phase === 'open') {
    if (openness >= thresholds.closedAtOrAbove) {
      return {
        state: {
          ...state,
          phase: 'closed',
          closureStartedMs: sample.timestampMs,
          closedSampleCount: 1,
          peakOpenness: openness,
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
        state: {
          ...state,
          phase: 'sustained',
          closureStartedMs: null,
          closedSampleCount: 0,
          peakOpenness: 0,
          lastOpenness: openness,
        },
        event: null,
        rejected: 'too-long',
      };
    }
    // Only a reading actually at closure level counts toward the sample floor.
    // A sample sitting in the hysteresis band keeps the closure alive but is not
    // itself evidence the eye was shut.
    const stillClosed = openness >= thresholds.closedAtOrAbove;
    return {
      state: {
        ...state,
        closedSampleCount: stillClosed ? state.closedSampleCount + 1 : state.closedSampleCount,
        // Every sample of the closure counts toward the depth, including one in
        // the hysteresis band: the deepest point is a fact about the closure
        // whether or not that particular reading was itself proof of closure.
        peakOpenness: Math.max(state.peakOpenness, openness),
        lastOpenness: openness,
      },
      event: null,
      rejected: null,
    };
  }

  // The eye has reopened. Decide whether that closure was a blink.
  const reopened: BlinkDetectorState = {
    ...state,
    phase: 'open',
    closureStartedMs: null,
    closedSampleCount: 0,
    peakOpenness: 0,
    lastOpenness: openness,
  };

  if (state.closureStartedMs === null) {
    // Defensive. Every route into `closed` records a start time, and an
    // abandoned closure now leaves for `sustained` instead of staying here — so
    // this should be unreachable. If it is ever reached, refusing to emit is the
    // safe direction: an event with no known start has no measurable duration.
    return { state: reopened, event: null, rejected: null };
  }
  if (closureMs < thresholds.minimumClosureMs) {
    return { state: reopened, event: null, rejected: 'too-short' };
  }
  // A closure seen in only one frame is indistinguishable from a mis-scored
  // frame, and at this sample rate one frame already satisfies the duration
  // bound on its own. A real blink is never this brief in sample terms.
  if (state.closedSampleCount < thresholds.minimumClosedSamples) {
    return { state: reopened, event: null, rejected: 'too-few-samples' };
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
    event: {
      atMs: sample.timestampMs,
      durationMs: closureMs,
      peakOpenness: Math.max(state.peakOpenness, openness),
      closedSampleCount: state.closedSampleCount,
    },
    rejected: null,
  };
}
