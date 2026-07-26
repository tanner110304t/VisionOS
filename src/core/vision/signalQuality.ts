/**
 * Decides whether a landmark reading is good enough to count.
 *
 * This exists because the previous implementation called a binary "did we find
 * a face" check a confidence value. It was not one: it could only ever be 1 or
 * 0, so `poor-signal` was unreachable and the UI implied a quality gate that
 * did not exist. This module replaces that with a small number of observable,
 * explainable checks, and is deliberately categorical rather than a
 * pseudo-precise score — the inputs do not support a number.
 */

export type SignalQuality = 'good' | 'limited' | 'unusable';

export interface SignalQualityThresholds {
  /**
   * Largest difference allowed between the two eyes before a reading is
   * treated as suspect. Real blinks are close to symmetric; a large gap
   * usually means one eye is occluded, off-frame, or badly scored.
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

/**
 * Judges one sample in isolation.
 *
 * Note what is *not* done: a missing reading never becomes "eyes open". An
 * absent signal and an open eye are different facts, and conflating them is how
 * a blink counter starts inventing data.
 */
export function assessSample(
  scores: RawEyeScores,
  thresholds: SignalQualityThresholds = defaultSignalQualityThresholds,
): SampleAssessment {
  if (!scores.faceFound) {
    return { quality: 'unusable', openness: null, reason: 'no-face' };
  }
  if (scores.left === null || scores.right === null) {
    return { quality: 'unusable', openness: null, reason: 'missing-eye-scores' };
  }
  if (!Number.isFinite(scores.left) || !Number.isFinite(scores.right)) {
    return { quality: 'unusable', openness: null, reason: 'non-finite-score' };
  }
  if (scores.left < 0 || scores.left > 1 || scores.right < 0 || scores.right > 1) {
    return { quality: 'unusable', openness: null, reason: 'score-out-of-range' };
  }

  if (Math.abs(scores.left - scores.right) > thresholds.maximumEyeAsymmetry) {
    // A face is visible, but this particular reading is not trustworthy. It is
    // reported separately from "no face" because the user fixes them
    // differently, and it is excluded from valid observation either way.
    return { quality: 'limited', openness: null, reason: 'eyes-disagree' };
  }

  return { quality: 'good', openness: (scores.left + scores.right) / 2, reason: null };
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
