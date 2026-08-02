import { describe, expect, it } from 'vitest';
import {
  createBlinkMetricsState,
  defaultBlinkMetricsConfig,
  recordObservation,
  summariseBlinkMetrics,
  type BlinkMetricsState,
} from '@core/vision/blinkMetrics';

/** Feeds one-second observations, each carrying `validMs` of usable signal. */
function observe(
  count: number,
  options: { blinksAt?: number[]; validMs?: number; startMs?: number } = {},
): BlinkMetricsState {
  const { blinksAt = [], validMs = 1000, startMs = 0 } = options;
  let state = createBlinkMetricsState();
  for (let index = 0; index < count; index += 1) {
    const timestampMs = startMs + (index + 1) * 1000;
    state = recordObservation(state, {
      timestampMs,
      validMs,
      blinks: blinksAt.filter((at) => at === index).length,
    });
  }
  return state;
}

describe('withholding a rate until it means something', () => {
  it('reports no rate before the minimum valid observation', () => {
    const state = observe(10);
    const summary = summariseBlinkMetrics(state, 10_000, 'tracking');

    expect(summary.blinksPerMinute).toBeNull();
    expect(summary.rateUnavailableReason).toBe('insufficient-observation');
  });

  it('reports a rate once enough valid observation exists', () => {
    const state = observe(30, { blinksAt: [1, 5, 9, 13, 17, 21, 25, 29] });
    const summary = summariseBlinkMetrics(state, 30_000, 'tracking');

    expect(summary.rateUnavailableReason).toBeNull();
    expect(summary.blinksPerMinute).toBe(16); // 8 blinks in 30s of valid time
  });

  it('still reports an exact session count before a rate is available', () => {
    const state = observe(5, { blinksAt: [0, 1, 2] });
    const summary = summariseBlinkMetrics(state, 5_000, 'tracking');

    expect(summary.sessionBlinkCount).toBe(3);
    expect(summary.blinksPerMinute).toBeNull();
  });
});

describe('absence is excluded from the denominator', () => {
  it('does not count unobserved time as time spent not blinking', () => {
    // 30 s of wall clock, but only 25 s of it had a usable signal.
    let state = createBlinkMetricsState();
    for (let index = 0; index < 30; index += 1) {
      state = recordObservation(state, {
        timestampMs: (index + 1) * 1000,
        validMs: index < 25 ? 1000 : 0,
        blinks: index < 25 && index % 5 === 0 ? 1 : 0,
      });
    }

    const summary = summariseBlinkMetrics(state, 30_000, 'tracking');
    expect(summary.validObservationMsInWindow).toBe(25_000);
    // 5 blinks over 25 s of valid time = 12/min, not 10/min over 30 s.
    expect(summary.blinksPerMinute).toBe(12);
  });

  it('withholds a rate when observation was mostly invalid', () => {
    let state = createBlinkMetricsState();
    for (let index = 0; index < 30; index += 1) {
      state = recordObservation(state, {
        timestampMs: (index + 1) * 1000,
        validMs: index < 5 ? 1000 : 0,
        blinks: 0,
      });
    }

    const summary = summariseBlinkMetrics(state, 30_000, 'tracking');
    expect(summary.rateUnavailableReason).toBe('insufficient-observation');
  });
});

describe('the rolling window', () => {
  it('drops observations older than the window', () => {
    const state = observe(120, { blinksAt: [0, 1, 2] });
    const summary = summariseBlinkMetrics(state, 120_000, 'tracking');

    // Those early blinks are long gone from the window...
    expect(summary.validObservationMsInWindow).toBeLessThanOrEqual(
      defaultBlinkMetricsConfig.windowMs,
    );
    expect(summary.blinksPerMinute).toBe(0);
    // ...but the session total is cumulative and keeps them.
    expect(summary.sessionBlinkCount).toBe(3);
  });

  it('states the window it describes', () => {
    const summary = summariseBlinkMetrics(observe(30), 30_000, 'tracking');
    expect(summary.windowMs).toBe(defaultBlinkMetricsConfig.windowMs);
  });
});

describe('signal state governs what is shown', () => {
  it('reports no rate when there is no face', () => {
    const summary = summariseBlinkMetrics(observe(30), 30_000, 'no-face');
    expect(summary.blinksPerMinute).toBeNull();
    expect(summary.rateUnavailableReason).toBe('no-signal');
  });

  it('reports no rate when the camera is off', () => {
    const summary = summariseBlinkMetrics(observe(30), 30_000, 'camera-off');
    expect(summary.rateUnavailableReason).toBe('no-signal');
  });

  it('reports no rate when the signal is poor', () => {
    const summary = summariseBlinkMetrics(observe(30), 30_000, 'poor-signal');
    expect(summary.rateUnavailableReason).toBe('no-signal');
  });
});

describe('staleness', () => {
  it('marks metrics stale when samples stop arriving', () => {
    const state = observe(30);
    const summary = summariseBlinkMetrics(state, 30_000 + 30_000, 'tracking');

    expect(summary.stale).toBe(true);
    expect(summary.blinksPerMinute).toBeNull();
    expect(summary.rateUnavailableReason).toBe('stale');
  });

  it('is not stale while samples keep arriving', () => {
    const state = observe(30);
    expect(summariseBlinkMetrics(state, 30_500, 'tracking').stale).toBe(false);
  });

  it('withholds time-since-last-blink once stale rather than letting it grow', () => {
    const state = observe(30, { blinksAt: [10] });
    expect(summariseBlinkMetrics(state, 30_000 + 60_000, 'tracking').msSinceLastBlink).toBeNull();
  });

  it('reports time since the last blink while tracking', () => {
    const state = observe(30, { blinksAt: [19] });
    // The blink landed on the observation ending at 20 s.
    expect(summariseBlinkMetrics(state, 30_000, 'tracking').msSinceLastBlink).toBe(10_000);
  });
});

describe('saying so when the detector has clearly stopped counting', () => {
  /**
   * The failure this exists for showed a camera reporting "face detected", a
   * rate of "0 per minute", and a blink count that had not moved in minutes.
   * Every one of those is a number the interface was happy to keep displaying,
   * so nothing in it ever said the detector had stopped working. The user found
   * out by watching the count for long enough to disbelieve it.
   */

  it('flags ample observation with no blinks at all', () => {
    const state = observe(40);
    const summary = summariseBlinkMetrics(state, 40_000, 'tracking');

    expect(summary.validObservationMsInWindow).toBeGreaterThanOrEqual(
      defaultBlinkMetricsConfig.minimumValidObservationMs,
    );
    expect(summary.noBlinksDespiteSignal).toBe(true);
  });

  it('stays quiet while a single blink is present', () => {
    const state = observe(40, { blinksAt: [5] });
    expect(summariseBlinkMetrics(state, 40_000, 'tracking').noBlinksDespiteSignal).toBe(false);
  });

  it('does not accuse the detector before there is enough observation to judge', () => {
    // Ten seconds of signal and no blinks is an ordinary quiet stretch, not
    // evidence of anything.
    const state = observe(10);
    expect(summariseBlinkMetrics(state, 10_000, 'tracking').noBlinksDespiteSignal).toBe(false);
  });

  it('does not accuse the detector when the signal itself is missing', () => {
    // Thirty seconds of samples that observed nothing usable. The detector is
    // not at fault for counting nothing, and the camera state already says so.
    const state = observe(30, { validMs: 0 });
    expect(summariseBlinkMetrics(state, 30_000, 'no-face').noBlinksDespiteSignal).toBe(false);
  });

  it('clears once blinks are counted again, so it cannot stick', () => {
    // The wedge-then-recovery path: a long silent stretch, then blinks resume.
    let state = observe(40);
    expect(summariseBlinkMetrics(state, 40_000, 'tracking').noBlinksDespiteSignal).toBe(true);

    state = recordObservation(state, { timestampMs: 41_000, validMs: 1000, blinks: 2 });
    expect(summariseBlinkMetrics(state, 41_000, 'tracking').noBlinksDespiteSignal).toBe(false);
  });

  it('re-appears if counting stops again after having worked', () => {
    // The reported shape exactly: blinks counted, then nothing for a full
    // window. The measure is windowed, so it must recover its own verdict.
    let state = observe(30, { blinksAt: [0, 5, 10] });
    expect(summariseBlinkMetrics(state, 30_000, 'tracking').noBlinksDespiteSignal).toBe(false);

    for (let index = 0; index < 60; index += 1) {
      state = recordObservation(state, {
        timestampMs: 30_000 + (index + 1) * 1000,
        validMs: 1000,
        blinks: 0,
      });
    }

    expect(summariseBlinkMetrics(state, 90_000, 'tracking').noBlinksDespiteSignal).toBe(true);
  });
});
