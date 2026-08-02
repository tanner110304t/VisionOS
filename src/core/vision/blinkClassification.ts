/**
 * Whether a completed closure looks like a *full* blink or a partial one.
 *
 * ## Why this is the metric that matters
 *
 * Blinks per minute is the number this product used to lead with, and it is the
 * wrong target. A blink that does not bring the lid margins together spreads
 * little tear film however often it is repeated, and the ocular-surface
 * literature associates incomplete blinking with symptoms more closely than
 * blink frequency alone. Rewarding a user for hitting a blink count can
 * therefore optimise the wrong variable outright.
 *
 * ## What this can and cannot see
 *
 * It sees one number per closure: how far the eye travelled, expressed against
 * that eye's own open baseline (`eyeOpennessBaseline.ts`). It does **not** see
 * lid-margin apposition, which is what "complete" means clinically. A webcam
 * blendshape score at typical resolution cannot resolve that, and no amount of
 * post-processing here will create it.
 *
 * So this module is deliberately built to be *uncertain by default*. It reports
 * three outcomes rather than two, refuses to classify when the inputs do not
 * support it, and names the reason every time it refuses. `probable-incomplete`
 * is the strongest word used, and it is a statement about a signal, not about
 * an eyelid.
 *
 * Everything downstream must treat this as **experimental** — see
 * `docs/product/adaptive-visual-recovery.md`. It is safe to show as a trend and
 * unsafe to show as a per-blink verdict, which is why the aggregate below
 * withholds a ratio until it has enough classified events to mean anything.
 *
 * Pure and dependency-free: no DOM, no MediaPipe, no clock.
 */

export type BlinkCompleteness = 'complete' | 'probable-incomplete' | 'uncertain';

/**
 * Why a closure could not be classified. Recorded rather than discarded,
 * because a detector that is uncertain for a *reason* can be diagnosed, and one
 * that is merely silent cannot.
 */
export type CompletenessUncertainty =
  | 'baseline-not-settled'
  | 'baseline-relearning'
  | 'signal-unsteady'
  | 'eyes-disagreed'
  | 'too-few-samples'
  | 'depth-between-bands';

export interface BlinkQualityThresholds {
  /**
   * Normalised closure depth at or above which a blink is called complete.
   *
   * High on purpose. The normalised scale saturates at 1 when the raw score
   * reaches the top of the baseline's headroom, so a genuine full closure
   * comfortably exceeds this; setting it lower would let a deep-but-partial
   * closure pass as complete, which is the error that matters most here.
   */
  completeAtOrAbove: number;
  /**
   * Depth at or below which a closure is called probably incomplete. Below the
   * complete band by a wide margin, leaving a dead zone between the two that is
   * reported as `uncertain` rather than being forced into whichever band is
   * nearer.
   */
  probablyIncompleteAtOrBelow: number;
  /** Confidence below which nothing is classified at all. */
  minimumConfidence: number;
  /**
   * Consecutive samples at closure level required before depth is believable.
   *
   * At the pipeline's 15 Hz a single sample spans about 67 ms, so a peak drawn
   * from one frame is as likely to be the moment the lid was crossing as the
   * moment it stopped. Two frames is the floor for saying anything about depth.
   */
  minimumClosedSamples: number;
  /**
   * Largest disagreement between the two eyes at the peak that still permits a
   * classification. Blinks are near-symmetric; a large gap means one eye was
   * occluded, foreshortened, or mis-scored, and its depth is not evidence.
   */
  maximumEyeDisagreement: number;
  /** Recent good-sample ratio below which the signal is too unsteady to judge. */
  minimumRecentGoodRatio: number;
}

export const defaultBlinkQualityThresholds: BlinkQualityThresholds = {
  completeAtOrAbove: 0.85,
  probablyIncompleteAtOrBelow: 0.65,
  minimumConfidence: 0.5,
  minimumClosedSamples: 2,
  maximumEyeDisagreement: 0.3,
  minimumRecentGoodRatio: 0.7,
};

/** Everything known about one completed closure at the moment it reopened. */
export interface BlinkQualityInput {
  /**
   * Deepest normalised closure reached, where 0 is this eye's own resting open
   * state and 1 is the top of its measurable range. Not an absolute measure of
   * lid position, and never treated as one.
   */
  peakNormalisedClosure: number;
  /** Consecutive samples scored closed during the closure. */
  closedSampleCount: number;
  /** Largest gap between the two eyes' normalised values during the closure. */
  peakEyeDisagreement: number;
  /** False while the per-eye baselines are still warming up. */
  baselineSettled: boolean;
  /** True when a baseline was discarded and relearned during this closure. */
  baselineRelearning: boolean;
  /** Proportion of recent samples graded good, from the stability tracker. */
  recentGoodRatio: number;
}

export interface BlinkQuality {
  completeness: BlinkCompleteness;
  /**
   * How much the inputs support the verdict, in `[0, 1]`. This is a signal
   * confidence, not a probability that the eyelid closed — nothing here can
   * estimate that.
   */
  confidence: number;
  /** Null only when `completeness` is not `uncertain`. */
  uncertaintyReason: CompletenessUncertainty | null;
}

/**
 * Grades one closure.
 *
 * Confidence is assessed first and independently of depth, so a deep reading
 * taken from an unusable signal is refused rather than believed. Only if the
 * signal is trustworthy is the depth allowed to decide anything.
 */
export function classifyBlink(
  input: BlinkQualityInput,
  thresholds: BlinkQualityThresholds = defaultBlinkQualityThresholds,
): BlinkQuality {
  const blocking = firstBlockingReason(input, thresholds);
  const confidence = confidenceFor(input, thresholds);

  if (blocking !== null) {
    return { completeness: 'uncertain', confidence, uncertaintyReason: blocking };
  }
  if (confidence < thresholds.minimumConfidence) {
    return { completeness: 'uncertain', confidence, uncertaintyReason: 'signal-unsteady' };
  }

  if (input.peakNormalisedClosure >= thresholds.completeAtOrAbove) {
    return { completeness: 'complete', confidence, uncertaintyReason: null };
  }
  if (input.peakNormalisedClosure <= thresholds.probablyIncompleteAtOrBelow) {
    return { completeness: 'probable-incomplete', confidence, uncertaintyReason: null };
  }
  // Between the bands. Reported as unknown rather than rounded to the nearer
  // one: the gap exists precisely because the measurement cannot separate them.
  return { completeness: 'uncertain', confidence, uncertaintyReason: 'depth-between-bands' };
}

/**
 * The first condition that makes classification impossible, in the order a
 * reader would check them: is there a baseline, is it stable, is the signal
 * steady, did the eyes agree, was there enough of the closure to measure.
 */
function firstBlockingReason(
  input: BlinkQualityInput,
  thresholds: BlinkQualityThresholds,
): CompletenessUncertainty | null {
  if (!input.baselineSettled) {
    return 'baseline-not-settled';
  }
  if (input.baselineRelearning) {
    // The scale itself moved during the closure, so the peak and the baseline
    // it is measured against do not describe the same thing.
    return 'baseline-relearning';
  }
  if (input.closedSampleCount < thresholds.minimumClosedSamples) {
    return 'too-few-samples';
  }
  if (input.peakEyeDisagreement > thresholds.maximumEyeDisagreement) {
    return 'eyes-disagreed';
  }
  if (input.recentGoodRatio < thresholds.minimumRecentGoodRatio) {
    return 'signal-unsteady';
  }
  return null;
}

/**
 * A blend of the same quality factors, so the number degrades smoothly instead
 * of stepping between "fine" and "refused". Reported even when classification
 * was blocked, because a caller diagnosing a run wants to see how close it was.
 */
function confidenceFor(input: BlinkQualityInput, thresholds: BlinkQualityThresholds): number {
  if (!input.baselineSettled || input.baselineRelearning) {
    return 0;
  }

  const steadiness = clamp01(input.recentGoodRatio);
  const agreement = clamp01(
    1 - input.peakEyeDisagreement / Math.max(thresholds.maximumEyeDisagreement, 1e-6),
  );
  // Two samples is the floor and four or more adds nothing further: a blink is
  // over in a handful of frames, so this saturates quickly by design.
  const coverage = clamp01((input.closedSampleCount - 1) / 3);

  return round3(steadiness * 0.4 + agreement * 0.35 + coverage * 0.25);
}

/* ----------------------------------------------------------------- aggregate */

export interface BlinkQualitySummary {
  completeCount: number;
  probableIncompleteCount: number;
  uncertainCount: number;
  /** Closures that were classified either way. The denominator for the ratio. */
  classifiedCount: number;
  /**
   * Share of classified closures that were complete, or null when too few have
   * been classified for a share to mean anything.
   *
   * Null rather than zero, always. "No usable classification yet" and "none of
   * your blinks were complete" are opposite messages, and a product that shows
   * the second when it means the first is telling the user something alarming
   * and false.
   */
  completeShare: number | null;
  /** Why the share is withheld, for the interface to explain rather than blank. */
  shareUnavailableReason: 'insufficient-classified-blinks' | null;
}

/**
 * How many classified closures are needed before a share is shown.
 *
 * At an ordinary blink rate this is a couple of minutes of clear observation.
 * Small enough to be reachable in a sitting, large enough that one unlucky run
 * of uncertain readings cannot swing the figure to an extreme.
 */
export const MINIMUM_CLASSIFIED_BLINKS_FOR_SHARE = 20;

export function summariseBlinkQuality(
  qualities: readonly Pick<BlinkQuality, 'completeness'>[],
  minimumClassified: number = MINIMUM_CLASSIFIED_BLINKS_FOR_SHARE,
): BlinkQualitySummary {
  let completeCount = 0;
  let probableIncompleteCount = 0;
  let uncertainCount = 0;

  for (const quality of qualities) {
    if (quality.completeness === 'complete') completeCount += 1;
    else if (quality.completeness === 'probable-incomplete') probableIncompleteCount += 1;
    else uncertainCount += 1;
  }

  const classifiedCount = completeCount + probableIncompleteCount;
  if (classifiedCount < minimumClassified) {
    return {
      completeCount,
      probableIncompleteCount,
      uncertainCount,
      classifiedCount,
      completeShare: null,
      shareUnavailableReason: 'insufficient-classified-blinks',
    };
  }

  return {
    completeCount,
    probableIncompleteCount,
    uncertainCount,
    classifiedCount,
    completeShare: round3(completeCount / classifiedCount),
    shareUnavailableReason: null,
  };
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
