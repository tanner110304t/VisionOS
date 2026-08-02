import { describe, expect, it } from 'vitest';
import {
  classifyBlink,
  defaultBlinkQualityThresholds,
  MINIMUM_CLASSIFIED_BLINKS_FOR_SHARE,
  summariseBlinkQuality,
  type BlinkQualityInput,
} from '@core/vision/blinkClassification';

/**
 * Completeness classification, which is the metric this product now leads with.
 *
 * What these can prove: that the bands, the dead zone, and every refusal to
 * classify behave as specified, from numbers alone.
 *
 * What they cannot prove: that a peak normalised closure of 0.9 corresponds to
 * lid-margin apposition on a real face. Nothing in this repository can
 * establish that, which is exactly why the classifier reports three outcomes
 * and why the feature ships marked experimental.
 */

/** A closure with everything in good order; individual tests spoil one thing. */
function goodClosure(overrides: Partial<BlinkQualityInput> = {}): BlinkQualityInput {
  return {
    peakNormalisedClosure: 0.95,
    closedSampleCount: 4,
    peakEyeDisagreement: 0.05,
    baselineSettled: true,
    baselineRelearning: false,
    recentGoodRatio: 1,
    ...overrides,
  };
}

describe('the three bands', () => {
  it('calls a deep, well-observed closure complete', () => {
    const result = classifyBlink(goodClosure());
    expect(result.completeness).toBe('complete');
    expect(result.uncertaintyReason).toBeNull();
    expect(result.confidence).toBeGreaterThan(0.8);
  });

  it('calls a shallow closure probably incomplete', () => {
    const result = classifyBlink(goodClosure({ peakNormalisedClosure: 0.55 }));
    expect(result.completeness).toBe('probable-incomplete');
    expect(result.uncertaintyReason).toBeNull();
  });

  it('refuses the gap between the bands rather than rounding to the nearer one', () => {
    // 0.75 sits between the two thresholds. Both answers would be a guess.
    const result = classifyBlink(goodClosure({ peakNormalisedClosure: 0.75 }));
    expect(result.completeness).toBe('uncertain');
    expect(result.uncertaintyReason).toBe('depth-between-bands');
  });

  it('treats the band edges as inclusive, so no depth is unclassifiable by accident', () => {
    const atComplete = classifyBlink(
      goodClosure({ peakNormalisedClosure: defaultBlinkQualityThresholds.completeAtOrAbove }),
    );
    const atIncomplete = classifyBlink(
      goodClosure({
        peakNormalisedClosure: defaultBlinkQualityThresholds.probablyIncompleteAtOrBelow,
      }),
    );
    expect(atComplete.completeness).toBe('complete');
    expect(atIncomplete.completeness).toBe('probable-incomplete');
  });
});

describe('refusing to classify, and saying why', () => {
  it('will not classify before the baseline exists', () => {
    // The first seconds of every run. A depth measured against no scale is not
    // a shallow blink, it is not a measurement.
    const result = classifyBlink(goodClosure({ baselineSettled: false }));
    expect(result.completeness).toBe('uncertain');
    expect(result.uncertaintyReason).toBe('baseline-not-settled');
    expect(result.confidence).toBe(0);
  });

  it('will not classify while the baseline is being rebuilt', () => {
    // A posture change mid-closure: the scale moved under the measurement.
    const result = classifyBlink(goodClosure({ baselineRelearning: true }));
    expect(result.completeness).toBe('uncertain');
    expect(result.uncertaintyReason).toBe('baseline-relearning');
  });

  it('will not judge depth from a single frame', () => {
    // One sample cannot distinguish the bottom of a closure from the lid
    // crossing on the way down.
    const result = classifyBlink(goodClosure({ closedSampleCount: 1 }));
    expect(result.completeness).toBe('uncertain');
    expect(result.uncertaintyReason).toBe('too-few-samples');
  });

  it('will not classify when the eyes disagree', () => {
    // One eye occluded, foreshortened by head rotation, or lost to glare. Its
    // depth is not evidence about the other one.
    const result = classifyBlink(goodClosure({ peakEyeDisagreement: 0.6 }));
    expect(result.completeness).toBe('uncertain');
    expect(result.uncertaintyReason).toBe('eyes-disagreed');
  });

  it('will not classify on an unsteady signal', () => {
    const result = classifyBlink(goodClosure({ recentGoodRatio: 0.3 }));
    expect(result.completeness).toBe('uncertain');
    expect(result.uncertaintyReason).toBe('signal-unsteady');
  });

  it('reports the blocking reason nearest the root of the problem', () => {
    // Everything is wrong at once. A missing baseline explains the rest, so it
    // is the one worth telling a person debugging this.
    const result = classifyBlink(
      goodClosure({
        baselineSettled: false,
        closedSampleCount: 1,
        peakEyeDisagreement: 0.9,
        recentGoodRatio: 0,
      }),
    );
    expect(result.uncertaintyReason).toBe('baseline-not-settled');
  });
});

describe('confidence', () => {
  it('degrades as the signal degrades rather than stepping to zero', () => {
    const strong = classifyBlink(goodClosure()).confidence;
    const middling = classifyBlink(goodClosure({ recentGoodRatio: 0.8 })).confidence;
    const weak = classifyBlink(
      goodClosure({ recentGoodRatio: 0.75, peakEyeDisagreement: 0.2, closedSampleCount: 2 }),
    ).confidence;

    expect(strong).toBeGreaterThan(middling);
    expect(middling).toBeGreaterThan(weak);
    expect(weak).toBeGreaterThan(0);
  });

  it('is reported even when classification was refused, so closeness is visible', () => {
    const result = classifyBlink(goodClosure({ peakEyeDisagreement: 0.35 }));
    expect(result.completeness).toBe('uncertain');
    expect(result.confidence).toBeGreaterThan(0);
  });

  it('saturates on sample coverage, because a blink is over in a few frames', () => {
    const four = classifyBlink(goodClosure({ closedSampleCount: 4 })).confidence;
    const twelve = classifyBlink(goodClosure({ closedSampleCount: 12 })).confidence;
    expect(twelve).toBe(four);
  });
});

describe('the aggregate', () => {
  const complete = { completeness: 'complete' as const };
  const incomplete = { completeness: 'probable-incomplete' as const };
  const uncertain = { completeness: 'uncertain' as const };

  it('withholds a share until enough closures have been classified', () => {
    const summary = summariseBlinkQuality([complete, complete, incomplete]);
    expect(summary.completeShare).toBeNull();
    expect(summary.shareUnavailableReason).toBe('insufficient-classified-blinks');
  });

  it('withholds null rather than zero, which would read as an alarming finding', () => {
    // "None of your blinks were complete" and "we have not classified enough
    // yet" are opposite messages. Only one of them is ever true here.
    const summary = summariseBlinkQuality([incomplete, incomplete]);
    expect(summary.completeShare).toBeNull();
    expect(summary.completeCount).toBe(0);
  });

  it('reports a share once there is enough to report', () => {
    const events = [
      ...Array.from({ length: 15 }, () => complete),
      ...Array.from({ length: 5 }, () => incomplete),
    ];
    const summary = summariseBlinkQuality(events);
    expect(summary.classifiedCount).toBe(MINIMUM_CLASSIFIED_BLINKS_FOR_SHARE);
    expect(summary.completeShare).toBe(0.75);
    expect(summary.shareUnavailableReason).toBeNull();
  });

  it('keeps uncertain closures out of the denominator', () => {
    const events = [
      ...Array.from({ length: 10 }, () => complete),
      ...Array.from({ length: 10 }, () => incomplete),
      ...Array.from({ length: 50 }, () => uncertain),
    ];
    const summary = summariseBlinkQuality(events);
    expect(summary.uncertainCount).toBe(50);
    expect(summary.classifiedCount).toBe(20);
    expect(summary.completeShare).toBe(0.5);
  });

  it('counts nothing from an empty run', () => {
    const summary = summariseBlinkQuality([]);
    expect(summary.classifiedCount).toBe(0);
    expect(summary.completeShare).toBeNull();
  });
});
