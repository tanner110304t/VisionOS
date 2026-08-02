import { describe, expect, it } from 'vitest';
import {
  combineNormalisedEyes,
  defaultSignalQualityThresholds,
  SignalStabilityTracker,
  unusableSample,
  validateRawScores,
} from '@core/vision/signalQuality';

const goodPair = combineNormalisedEyes(0.1, 0.12);

describe('validating what the model returned', () => {
  it('passes two readable scores through unchanged', () => {
    const result = validateRawScores({ faceFound: true, left: 0.2, right: 0.4 });
    expect(result).toEqual({ usable: true, left: 0.2, right: 0.4 });
  });

  it('refuses a sample with no face', () => {
    const result = validateRawScores({ faceFound: false, left: null, right: null });
    expect(result).toEqual({ usable: false, reason: 'no-face' });
  });

  it('refuses a sample missing an eye score', () => {
    expect(validateRawScores({ faceFound: true, left: 0.2, right: null })).toEqual({
      usable: false,
      reason: 'missing-eye-scores',
    });
  });

  it('refuses a non-finite score', () => {
    expect(validateRawScores({ faceFound: true, left: Number.NaN, right: 0.2 })).toEqual({
      usable: false,
      reason: 'non-finite-score',
    });
  });

  it('refuses a score outside 0 to 1', () => {
    expect(validateRawScores({ faceFound: true, left: 1.4, right: 0.2 }).usable).toBe(false);
    expect(validateRawScores({ faceFound: true, left: -0.1, right: 0.2 }).usable).toBe(false);
  });
});

describe('absence is never treated as an open eye', () => {
  it('carries no openness for any refusal reason', () => {
    for (const reason of [
      'no-face',
      'missing-eye-scores',
      'non-finite-score',
      'score-out-of-range',
    ] as const) {
      expect(unusableSample(reason).openness).toBeNull();
      expect(unusableSample(reason).quality).toBe('unusable');
    }
  });
});

describe('combining the two eyes', () => {
  it('averages baseline-relative values', () => {
    const result = combineNormalisedEyes(0.2, 0.4);
    expect(result.quality).toBe('good');
    expect(result.openness).toBeCloseTo(0.3);
  });

  it('reports no reason when nothing is wrong', () => {
    expect(goodPair.reason).toBeNull();
  });

  it('treats badly disagreeing eyes as limited, not good', () => {
    // One eye occluded or mis-scored: a face is visible, but this reading is
    // not worth counting.
    const result = combineNormalisedEyes(0.05, 0.95);
    expect(result.quality).toBe('limited');
    expect(result.reason).toBe('eyes-disagree');
    expect(result.openness).toBeNull();
  });

  it('accepts a normal asymmetric blink', () => {
    // Real blinks are not perfectly symmetric; the limit has to allow that.
    expect(combineNormalisedEyes(0.6, 0.85).quality).toBe('good');
  });

  it('separates "limited" from "unusable" so the UI can say which', () => {
    expect(unusableSample('no-face').quality).toBe('unusable');
    expect(combineNormalisedEyes(0.0, 0.9).quality).toBe('limited');
  });
});

describe('a missing baseline is warm-up, not failure', () => {
  // The distinction matters to the user: "still settling" and "cannot read your
  // eyes" call for completely different reactions, and only one of them is a
  // problem they can do anything about.
  it('reports warming up when either eye has no baseline yet', () => {
    expect(combineNormalisedEyes(null, 0.1).reason).toBe('baseline-warming-up');
    expect(combineNormalisedEyes(0.1, null).reason).toBe('baseline-warming-up');
    expect(combineNormalisedEyes(null, null).reason).toBe('baseline-warming-up');
  });

  it('produces no openness while warming up', () => {
    expect(combineNormalisedEyes(null, 0.1).openness).toBeNull();
  });

  it('is limited rather than unusable, because the camera is working', () => {
    expect(combineNormalisedEyes(null, null).quality).toBe('limited');
  });
});

describe('temporal stability', () => {
  const window = defaultSignalQualityThresholds.recentSampleWindow;
  const noFace = (): ReturnType<typeof unusableSample> => unusableSample('no-face');

  it('trusts a steady stream of good samples', () => {
    const tracker = new SignalStabilityTracker();
    let last = goodPair;
    for (let index = 0; index < window * 2; index += 1) {
      last = tracker.observe(combineNormalisedEyes(0.1, 0.12));
    }
    expect(last.quality).toBe('good');
    expect(tracker.recentGoodRatio()).toBe(1);
  });

  it('downgrades a good sample surrounded by bad ones', () => {
    const tracker = new SignalStabilityTracker();
    // Fill the window with unusable samples...
    for (let index = 0; index < window; index += 1) {
      tracker.observe(noFace());
    }
    // ...so a single good reading is not yet a usable signal.
    const result = tracker.observe(combineNormalisedEyes(0.1, 0.12));
    expect(result.quality).toBe('limited');
    expect(result.reason).toBe('unstable-recent-signal');
    expect(result.openness).toBeNull();
  });

  it('recovers once the signal is consistently good again', () => {
    const tracker = new SignalStabilityTracker();
    for (let index = 0; index < window; index += 1) {
      tracker.observe(noFace());
    }
    let last = tracker.observe(combineNormalisedEyes(0.1, 0.12));
    for (let index = 0; index < window; index += 1) {
      last = tracker.observe(combineNormalisedEyes(0.1, 0.12));
    }
    expect(last.quality).toBe('good');
  });

  it('does not judge stability before it has enough history', () => {
    const tracker = new SignalStabilityTracker();
    expect(tracker.observe(combineNormalisedEyes(0.1, 0.12)).quality).toBe('good');
  });

  it('reports the recent good ratio for diagnostics', () => {
    const tracker = new SignalStabilityTracker();
    tracker.observe(combineNormalisedEyes(0.1, 0.12));
    tracker.observe(noFace());
    expect(tracker.recentGoodRatio()).toBeCloseTo(0.5);
  });

  it('clears its history on reset', () => {
    const tracker = new SignalStabilityTracker();
    tracker.observe(combineNormalisedEyes(0.1, 0.12));
    tracker.reset();
    expect(tracker.recentGoodRatio()).toBe(0);
  });
});

describe('the asymmetry limit measures movement, not per-eye offset', () => {
  /**
   * The regression this pins down: eye agreement used to be judged on raw
   * blendshape scores. A head turned even slightly foreshortens one eye and
   * shifts its score independently of any eyelid movement, so ordinary
   * off-centre gaze was being scored as an untrustworthy reading. Once each eye
   * is expressed relative to its own baseline, a constant offset disappears and
   * only genuine disagreement about movement is left.
   */
  it('accepts eyes that agree after their own offsets are removed', () => {
    const leftOffset = 0.3;
    const rightOffset = 0.05;
    // Raw scores 0.35 and 0.10 would differ by 0.25 in the same direction all
    // day; relative to their own baselines both eyes read the same.
    expect(combineNormalisedEyes(0.35 - leftOffset, 0.1 - rightOffset).quality).toBe('good');
  });

  it('still rejects a genuinely occluded eye', () => {
    expect(combineNormalisedEyes(0.02, 0.9).quality).toBe('limited');
  });
});
