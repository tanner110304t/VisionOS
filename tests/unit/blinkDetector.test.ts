import { describe, expect, it } from 'vitest';
import {
  applyBlinkSample,
  createBlinkDetectorState,
  defaultBlinkThresholds,
  type BlinkDetectorState,
  type BlinkEvent,
} from '@core/vision/blinkDetector';

/**
 * Synthetic openness sequences only. No face imagery exists anywhere in this
 * repository, and none is needed: the detector is a function of numbers.
 */
interface Run {
  state: BlinkDetectorState;
  events: BlinkEvent[];
  rejections: string[];
}

/** Feeds `(timeMs, openness)` pairs through the detector. */
function feed(samples: [number, number | null][], start = createBlinkDetectorState()): Run {
  let state = start;
  const events: BlinkEvent[] = [];
  const rejections: string[] = [];

  for (const [timestampMs, openness] of samples) {
    const step = applyBlinkSample(state, { timestampMs, openness });
    state = step.state;
    if (step.event !== null) events.push(step.event);
    if (step.rejected !== null) rejections.push(step.rejected);
  }
  return { state, events, rejections };
}

/** A closure of `durationMs`, sampled every 20 ms, starting at `startMs`. */
function blink(startMs: number, durationMs: number): [number, number | null][] {
  const samples: [number, number | null][] = [[startMs - 20, 0.1]];
  for (let t = startMs; t < startMs + durationMs; t += 20) {
    samples.push([t, 0.9]);
  }
  samples.push([startMs + durationMs, 0.1]);
  return samples;
}

describe('detecting a blink', () => {
  it('emits one event for one closure and reopening', () => {
    const run = feed(blink(1000, 200));
    expect(run.events).toHaveLength(1);
    expect(run.state.blinkCount).toBe(1);
  });

  it('reports how long the eye was closed', () => {
    const run = feed(blink(1000, 200));
    expect(run.events[0]?.durationMs).toBe(200);
  });

  it('counts ten separate blinks as ten events', () => {
    let state = createBlinkDetectorState();
    let total = 0;
    for (let index = 0; index < 10; index += 1) {
      const run = feed(blink(1000 + index * 1000, 200), state);
      state = run.state;
      total += run.events.length;
    }
    expect(total).toBe(10);
    expect(state.blinkCount).toBe(10);
  });

  it('emits nothing while the eye simply stays open', () => {
    const run = feed([
      [0, 0.05],
      [100, 0.1],
      [200, 0.08],
      [300, 0.02],
    ]);
    expect(run.events).toHaveLength(0);
  });
});

describe('rejecting implausible closures', () => {
  it('ignores a closure shorter than the minimum', () => {
    const run = feed([
      [0, 0.1],
      [20, 0.9],
      [40, 0.1],
    ]);
    expect(run.events).toHaveLength(0);
    expect(run.rejections).toContain('too-short');
  });

  it('ignores a closure longer than the maximum', () => {
    const run = feed(blink(1000, 900));
    expect(run.events).toHaveLength(0);
    expect(run.rejections).toContain('too-long');
  });

  it('accepts a closure exactly at the minimum bound', () => {
    const run = feed([
      [0, 0.1],
      [20, 0.9],
      [defaultBlinkThresholds.minimumClosureMs + 20, 0.1],
    ]);
    expect(run.events).toHaveLength(1);
  });
});

describe('a sustained closure is not repeated blinks', () => {
  it('emits nothing while the eyes are held shut for ten seconds', () => {
    const samples: [number, number | null][] = [[0, 0.1]];
    for (let t = 100; t <= 10_000; t += 50) {
      samples.push([t, 0.95]);
    }
    const run = feed(samples);
    expect(run.events).toHaveLength(0);
    expect(run.state.blinkCount).toBe(0);
  });

  it('emits nothing when the eyes finally reopen after a long closure', () => {
    const samples: [number, number | null][] = [[0, 0.1]];
    for (let t = 100; t <= 5_000; t += 50) {
      samples.push([t, 0.95]);
    }
    samples.push([5_050, 0.05]);

    const run = feed(samples);
    expect(run.events).toHaveLength(0);
  });

  it('detects a normal blink again after a sustained closure ends', () => {
    const samples: [number, number | null][] = [[0, 0.1]];
    for (let t = 100; t <= 3_000; t += 50) {
      samples.push([t, 0.95]);
    }
    samples.push([3_050, 0.05]);

    const afterHold = feed(samples);
    const later = feed(blink(5_000, 200), afterHold.state);
    expect(later.events).toHaveLength(1);
  });
});

describe('threshold noise cannot manufacture blinks', () => {
  it('ignores a signal oscillating inside the hysteresis band', () => {
    const samples: [number, number | null][] = [[0, 0.1]];
    for (let t = 100; t < 3_000; t += 40) {
      // Between openAtOrBelow (0.35) and closedAtOrAbove (0.5): neither state.
      samples.push([t, t % 80 === 0 ? 0.42 : 0.38]);
    }
    const run = feed(samples);
    expect(run.events).toHaveLength(0);
  });

  it('applies a refractory period between consecutive blinks', () => {
    const run = feed([
      [0, 0.1],
      [20, 0.9],
      [120, 0.1], // first blink, 100 ms closure
      [140, 0.9],
      [220, 0.1], // second closure ends within the refractory window
    ]);
    expect(run.events).toHaveLength(1);
    expect(run.rejections).toContain('refractory');
  });

  it('allows a second blink once the refractory period has passed', () => {
    const first = feed(blink(1000, 200));
    const second = feed(blink(2000, 200), first.state);
    expect(second.events).toHaveLength(1);
  });
});

describe('losing the face', () => {
  it('does not complete a blink that was interrupted by signal loss', () => {
    const run = feed([
      [0, 0.1],
      [20, 0.9], // closing
      [40, null], // face lost mid-closure
      [200, 0.1], // reacquired, already open
    ]);
    expect(run.events).toHaveLength(0);
    expect(run.rejections).toContain('signal-lost');
  });

  it('reports no openness reading while the signal is absent', () => {
    const run = feed([
      [0, 0.1],
      [20, null],
    ]);
    expect(run.state.phase).toBe('signal-lost');
    expect(run.state.lastOpenness).toBeNull();
  });

  it('does not treat absence as an open eye', () => {
    // A long gap with no face must not read as a very long "open" stretch that
    // then closes into a blink on reacquisition.
    const samples: [number, number | null][] = [[0, 0.1]];
    for (let t = 20; t < 2_000; t += 20) samples.push([t, null]);
    samples.push([2_020, 0.9]);
    samples.push([2_200, 0.1]);

    const run = feed(samples);
    // Reacquiring while closed, then opening, is a plausible blink and counts.
    // What must not happen is an event generated during the blind period.
    expect(run.events.every((event) => event.atMs >= 2_000)).toBe(true);
  });

  it('resumes counting normally after the face returns', () => {
    const lost = feed([
      [0, 0.1],
      [20, null],
      [40, null],
    ]);
    const back = feed(blink(1_000, 200), lost.state);
    expect(back.events).toHaveLength(1);
  });
});
