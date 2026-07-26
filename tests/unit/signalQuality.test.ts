import { describe, expect, it } from 'vitest';
import {
  assessSample,
  defaultSignalQualityThresholds,
  SignalStabilityTracker,
} from '@core/vision/signalQuality';

const good = { faceFound: true, left: 0.1, right: 0.12 };

describe('a usable reading', () => {
  it('averages the two eyes', () => {
    const result = assessSample({ faceFound: true, left: 0.2, right: 0.4 });
    expect(result.quality).toBe('good');
    expect(result.openness).toBeCloseTo(0.3);
  });

  it('reports no reason when nothing is wrong', () => {
    expect(assessSample(good).reason).toBeNull();
  });
});

describe('absence is never treated as an open eye', () => {
  it('returns no openness when there is no face', () => {
    const result = assessSample({ faceFound: false, left: null, right: null });
    expect(result.quality).toBe('unusable');
    expect(result.openness).toBeNull();
    expect(result.reason).toBe('no-face');
  });

  it('returns no openness when an eye score is missing', () => {
    const result = assessSample({ faceFound: true, left: 0.2, right: null });
    expect(result.quality).toBe('unusable');
    expect(result.openness).toBeNull();
    expect(result.reason).toBe('missing-eye-scores');
  });
});

describe('refusing readings that cannot be trusted', () => {
  it('rejects a non-finite score', () => {
    const result = assessSample({ faceFound: true, left: Number.NaN, right: 0.2 });
    expect(result.quality).toBe('unusable');
    expect(result.reason).toBe('non-finite-score');
  });

  it('rejects a score outside 0 to 1', () => {
    expect(assessSample({ faceFound: true, left: 1.4, right: 0.2 }).reason).toBe(
      'score-out-of-range',
    );
    expect(assessSample({ faceFound: true, left: -0.1, right: 0.2 }).reason).toBe(
      'score-out-of-range',
    );
  });

  it('treats badly disagreeing eyes as limited, not good', () => {
    // One eye occluded or mis-scored: a face is visible, but this reading is
    // not worth counting.
    const result = assessSample({ faceFound: true, left: 0.05, right: 0.95 });
    expect(result.quality).toBe('limited');
    expect(result.reason).toBe('eyes-disagree');
    expect(result.openness).toBeNull();
  });

  it('accepts a normal asymmetric blink', () => {
    // Real blinks are not perfectly symmetric; the limit has to allow that.
    expect(assessSample({ faceFound: true, left: 0.6, right: 0.85 }).quality).toBe('good');
  });

  it('separates "limited" from "unusable" so the UI can say which', () => {
    expect(assessSample({ faceFound: false, left: null, right: null }).quality).toBe('unusable');
    expect(assessSample({ faceFound: true, left: 0.0, right: 0.9 }).quality).toBe('limited');
  });
});

describe('temporal stability', () => {
  const window = defaultSignalQualityThresholds.recentSampleWindow;

  it('trusts a steady stream of good samples', () => {
    const tracker = new SignalStabilityTracker();
    let last = assessSample(good);
    for (let index = 0; index < window * 2; index += 1) {
      last = tracker.observe(assessSample(good));
    }
    expect(last.quality).toBe('good');
    expect(tracker.recentGoodRatio()).toBe(1);
  });

  it('downgrades a good sample surrounded by bad ones', () => {
    const tracker = new SignalStabilityTracker();
    // Fill the window with unusable samples...
    for (let index = 0; index < window; index += 1) {
      tracker.observe(assessSample({ faceFound: false, left: null, right: null }));
    }
    // ...so a single good reading is not yet a usable signal.
    const result = tracker.observe(assessSample(good));
    expect(result.quality).toBe('limited');
    expect(result.reason).toBe('unstable-recent-signal');
    expect(result.openness).toBeNull();
  });

  it('recovers once the signal is consistently good again', () => {
    const tracker = new SignalStabilityTracker();
    for (let index = 0; index < window; index += 1) {
      tracker.observe(assessSample({ faceFound: false, left: null, right: null }));
    }
    let last = tracker.observe(assessSample(good));
    for (let index = 0; index < window; index += 1) {
      last = tracker.observe(assessSample(good));
    }
    expect(last.quality).toBe('good');
  });

  it('does not judge stability before it has enough history', () => {
    const tracker = new SignalStabilityTracker();
    expect(tracker.observe(assessSample(good)).quality).toBe('good');
  });

  it('reports the recent good ratio for diagnostics', () => {
    const tracker = new SignalStabilityTracker();
    tracker.observe(assessSample(good));
    tracker.observe(assessSample({ faceFound: false, left: null, right: null }));
    expect(tracker.recentGoodRatio()).toBeCloseTo(0.5);
  });

  it('clears its history on reset', () => {
    const tracker = new SignalStabilityTracker();
    tracker.observe(assessSample(good));
    tracker.reset();
    expect(tracker.recentGoodRatio()).toBe(0);
  });
});
