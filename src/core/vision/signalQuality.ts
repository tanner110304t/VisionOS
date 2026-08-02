/**
 * Decides whether a landmark reading is good enough to count.
 *
 * This exists because the previous implementation called a binary "did we find
 * a face" check a confidence value. It was not one: it could only ever be 1 or
 * 0, so `poor-signal` was unreachable and the UI implied a quality gate that
 * did not exist. This module replaces that with a small number of observable,
 * explainable checks, and is deliberately categorical rather than a
 * pseudo-precise score — the inputs do not support a number.
 *
 * The work is split in two because the two halves ask different questions.
 * `validateRawScores` asks whether the model returned anything usable at all,
 * which is a property of the raw scores. `combineNormalisedEyes` asks whether
 * the two eyes agree, which is only meaningful *after* each eye has been
 * expressed relative to its own baseline — see `eyeOpennessBaseline.ts`.
 * Comparing raw scores across eyes penalised ordinary off-centre gaze, because
 * a head turned even slightly foreshortens one eye and shifts its score
 * independently of any eyelid movement.
 */

export type SignalQuality = 'good' | 'limited' | 'unusable';

export interface SignalQualityThresholds {
  /**
   * Largest difference allowed between the two eyes before a reading is
   * treated as suspect. Applied to baseline-relative values, so it measures
   * disagreement about *movement* rather than a constant per-eye offset. Real
   * blinks are close to symmetric; a large gap usually means one eye is
   * occluded, off-frame, or badly scored.
   */
  maximumEyeAsymmetry: number;
  /** Fraction of recent samples that must be good before the signal is trusted. */
  minimumRecentGoodRatio: number;
  /** How many recent samples that ratio is measured over. */
  recentSampleWindow: number;
}

export const defaultSignalQualityThresholds: SignalQualityThresholds = {
  maximumEyeAsymmetry: 0.45,
  minimumRecentGoodRatio: 0.6,
  recentSampleWindow: 15,
};

export type QualityReason =
  | 'no-face'
  | 'missing-eye-scores'
  | 'non-finite-score'
  | 'score-out-of-range'
  | 'baseline-warming-up'
  | 'eyes-disagree'
  | 'unstable-recent-signal'
  | null;

export interface SampleAssessment {
  quality: SignalQuality;
  /** The combined openness value, or null when it must not be used. */
  openness: number | null;
  reason: QualityReason;
}

export interface RawEyeScores {
  faceFound: boolean;
  left: number | null;
  right: number | null;
}

export type RawValidation =
  | { usable: true; left: number; right: number }
  | { usable: false; reason: Exclude<QualityReason, null> };

/**
 * Checks that the model actually produced two readable eye scores.
 *
 * Note what is *not* done: a missing reading never becomes "eyes open". An
 * absent signal and an open eye are different facts, and conflating them is how
 * a blink counter starts inventing data.
 */
export function validateRawScores(scores: RawEyeScores): RawValidation {
  if (!scores.faceFound) {
    return { usable: false, reason: 'no-face' };
  }
  if (scores.left === null || scores.right === null) {
    return { usable: false, reason: 'missing-eye-scores' };
  }
  if (!Number.isFinite(scores.left) || !Number.isFinite(scores.right)) {
    return { usable: false, reason: 'non-finite-score' };
  }
  if (scores.left < 0 || scores.left > 1 || scores.right < 0 || scores.right > 1) {
    return { usable: false, reason: 'score-out-of-range' };
  }
  return { usable: true, left: scores.left, right: scores.right };
}

/** Turns a refusal from `validateRawScores` into a full assessment. */
export function unusableSample(reason: Exclude<QualityReason, null>): SampleAssessment {
  return { quality: reason === 'eyes-disagree' ? 'limited' : 'unusable', openness: null, reason };
}

/**
 * Combines two baseline-relative eye values into a single openness figure.
 *
 * Either value may be null, meaning that eye has no baseline yet. That is a
 * warm-up condition rather than a fault, and it is reported as such so the
 * diagnostics distinguish "not ready" from "not working".
 */
export function combineNormalisedEyes(
  left: number | null,
  right: number | null,
  thresholds: SignalQualityThresholds = defaultSignalQualityThresholds,
): SampleAssessment {
  if (left === null || right === null) {
    return { quality: 'limited', openness: null, reason: 'baseline-warming-up' };
  }

  if (Math.abs(left - right) > thresholds.maximumEyeAsymmetry) {
    // A face is visible, but this particular reading is not trustworthy. It is
    // reported separately from "no face" because the user fixes them
    // differently, and it is excluded from valid observation either way.
    return { quality: 'limited', openness: null, reason: 'eyes-disagree' };
  }

  return { quality: 'good', openness: (left + right) / 2, reason: null };
}

/**
 * Tracks how steady the signal has been over the last few samples.
 *
 * A single good sample surrounded by bad ones is not a usable signal, so
 * quality also depends on recent history rather than on the current frame
 * alone.
 */
export class SignalStabilityTracker {
  private readonly recent: boolean[] = [];

  constructor(
    private readonly thresholds: SignalQualityThresholds = defaultSignalQualityThresholds,
  ) {}

  /** Folds this sample into the history and returns the effective quality. */
  observe(assessment: SampleAssessment): SampleAssessment {
    this.recent.push(assessment.quality === 'good');
    if (this.recent.length > this.thresholds.recentSampleWindow) {
      this.recent.shift();
    }

    if (assessment.quality !== 'good') {
      return assessment;
    }

    // Only judge stability once there is enough history to judge it with.
    if (this.recent.length < this.thresholds.recentSampleWindow) {
      return assessment;
    }

    const goodCount = this.recent.filter(Boolean).length;
    const ratio = goodCount / this.recent.length;
    if (ratio < this.thresholds.minimumRecentGoodRatio) {
      return { quality: 'limited', openness: null, reason: 'unstable-recent-signal' };
    }

    return assessment;
  }

  /** Proportion of recent samples that were good, for the diagnostics panel. */
  recentGoodRatio(): number {
    if (this.recent.length === 0) {
      return 0;
    }
    return this.recent.filter(Boolean).length / this.recent.length;
  }

  reset(): void {
    this.recent.length = 0;
  }
}
