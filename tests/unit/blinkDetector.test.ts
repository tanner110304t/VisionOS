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
      [50, 0.9],
      [defaultBlinkThresholds.minimumClosureMs + 20, 0.1],
    ]);
    expect(run.events).toHaveLength(1);
  });
});

describe('a closure seen in one frame is not a blink', () => {
  /**
   * The duration bound alone filters nothing the sampler cannot resolve. The
   * pipeline samples at 15 Hz, so one sample already spans about 67 ms and
   * clears `minimumClosureMs` unaided — meaning a single mis-scored frame, of
   * the kind a fast head turn produces, was enough to be counted.
   *
   * A real closure is 100–150 ms and is always seen in several consecutive
   * frames, so this costs no real blink.
   */
  const samplePeriodMs = 1000 / 15;

  it('rejects a single elevated sample at the real sampling rate', () => {
    const run = feed([
      [0, 0.1],
      [samplePeriodMs, 0.9],
      [samplePeriodMs * 2, 0.1],
    ]);
    expect(run.events).toHaveLength(0);
    expect(run.rejections).toContain('too-few-samples');
  });

  it('accepts a closure seen in two consecutive samples', () => {
    const run = feed([
      [0, 0.1],
      [samplePeriodMs, 0.9],
      [samplePeriodMs * 2, 0.9],
      [samplePeriodMs * 3, 0.1],
    ]);
    expect(run.events).toHaveLength(1);
  });

  it('does not count a hysteresis-band sample as evidence of closure', () => {
    // 0.42 sits between the open and closed thresholds. It keeps the closure
    // alive but is not itself a reading that the eye was shut.
    const run = feed([
      [0, 0.1],
      [samplePeriodMs, 0.9],
      [samplePeriodMs * 2, 0.42],
      [samplePeriodMs * 3, 0.1],
    ]);
    expect(run.events).toHaveLength(0);
    expect(run.rejections).toContain('too-few-samples');
  });

  it('still counts an ordinary blink at the real sampling rate', () => {
    // 133 ms closed — two samples at 15 Hz, which is what a normal blink looks
    // like to this pipeline.
    const run = feed([
      [0, 0.1],
      [samplePeriodMs, 0.92],
      [samplePeriodMs * 2, 0.88],
      [samplePeriodMs * 3, 0.08],
    ]);
    expect(run.events).toHaveLength(1);
    expect(run.state.blinkCount).toBe(1);
  });

  it('counts a longer blink normally', () => {
    const run = feed([
      [0, 0.1],
      [samplePeriodMs, 0.9],
      [samplePeriodMs * 2, 0.95],
      [samplePeriodMs * 3, 0.93],
      [samplePeriodMs * 4, 0.1],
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

describe('an abandoned closure is a phase of its own', () => {
  /**
   * `sustained` was introduced to fix a failure that only appears when the
   * resting openness sits inside the hysteresis band — above the reopening
   * threshold but below the closing one, which is what a raised baseline
   * produces. The detector could enter `closed` and then had no route out,
   * because leaving required a reading it would never see again. It stayed
   * there for the rest of the session, silently counting nothing.
   */
  const raisedBaseline = 0.42;

  it('moves to sustained once a closure passes the maximum', () => {
    const samples: [number, number | null][] = [[0, 0.1]];
    for (let t = 100; t <= 1_500; t += 50) samples.push([t, 0.95]);
    expect(feed(samples).state.phase).toBe('sustained');
  });

  it('leaves sustained without needing the full reopening threshold', () => {
    const samples: [number, number | null][] = [[0, 0.1]];
    for (let t = 100; t <= 1_500; t += 50) samples.push([t, 0.95]);
    // Above openAtOrBelow (0.35) and so never a "reopening", but plainly not
    // closed either.
    samples.push([1_550, raisedBaseline]);
    expect(feed(samples).state.phase).toBe('open');
  });

  it('cannot be wedged shut by a resting value inside the hysteresis band', () => {
    const samples: [number, number | null][] = [[0, raisedBaseline]];
    let t = 50;
    for (let cycle = 0; cycle < 20; cycle += 1) {
      samples.push([t, 0.9]);
      t += 50;
      samples.push([t, 0.9]);
      t += 50;
      for (let hold = 0; hold < 18; hold += 1) {
        samples.push([t, raisedBaseline]);
        t += 50;
      }
    }
    const run = feed(samples);
    // Nothing is counted — fixed thresholds cannot see these closures — but the
    // detector is left in a state it can still work from.
    expect(run.state.phase).toBe('open');
  });

  it('emits nothing on the way out of sustained', () => {
    const samples: [number, number | null][] = [[0, 0.1]];
    for (let t = 100; t <= 1_500; t += 50) samples.push([t, 0.95]);
    samples.push([1_550, raisedBaseline]);
    samples.push([1_600, 0.05]);
    expect(feed(samples).events).toHaveLength(0);
  });

  it('reports the abandoned closure exactly once', () => {
    const samples: [number, number | null][] = [[0, 0.1]];
    for (let t = 100; t <= 3_000; t += 50) samples.push([t, 0.95]);
    const run = feed(samples);
    expect(run.rejections.filter((reason) => reason === 'too-long')).toHaveLength(1);
  });

  it('counts a normal blink immediately after leaving sustained', () => {
    const samples: [number, number | null][] = [[0, 0.1]];
    for (let t = 100; t <= 1_500; t += 50) samples.push([t, 0.95]);
    samples.push([1_550, raisedBaseline]);
    const after = feed(samples);
    expect(feed(blink(3_000, 200), after.state).events).toHaveLength(1);
  });

  it('treats signal loss during a sustained closure as loss, not a blink', () => {
    const samples: [number, number | null][] = [[0, 0.1]];
    for (let t = 100; t <= 1_500; t += 50) samples.push([t, 0.95]);
    samples.push([1_550, null]);
    samples.push([1_600, 0.05]);
    const run = feed(samples);
    expect(run.events).toHaveLength(0);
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
      [70, 0.9],
      [120, 0.1], // first blink, 100 ms closure over two closed samples
      [140, 0.9],
      [180, 0.9],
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
    samples.push([2_040, 0.9]);
    samples.push([2_200, 0.1]);

    const run = feed(samples);
    expect(run.events).toHaveLength(0);
  });
});

describe('a blink cannot be reconstructed from a signal we did not have', () => {
  /**
   * The reported false positive: fast head turns and glances across the room
   * were sometimes counted as blinks.
   *
   * The mechanism was here. Reacquiring the face while the eye already read
   * closed used to open a fresh closure stamped with the current time, so an
   * eye that opened shortly afterwards produced a blink measured from a moment
   * that was never observed. The closing edge is the evidence, and during the
   * dropout there wasn't any.
   */
  it('does not count a closure that began while the signal was absent', () => {
    const run = feed([
      [0, 0.1],
      [20, null], // signal lost — a fast turn, a bad frame
      [40, null],
      [60, 0.9], // back, and the eye happens to read closed
      [80, 0.9],
      [200, 0.1], // and opens: a textbook blink shape, entirely unobserved
    ]);
    expect(run.events).toHaveLength(0);
    expect(run.rejections).toContain('unattributable');
  });

  it('reports the reacquisition rather than passing over it', () => {
    const run = feed([
      [0, 0.1],
      [20, null],
      [40, 0.9],
    ]);
    expect(run.state.phase).toBe('sustained');
    expect(run.rejections).toContain('unattributable');
  });

  it('reacquiring an open eye is unremarkable and needs no rejection', () => {
    const run = feed([
      [0, 0.1],
      [20, null],
      [40, 0.1],
    ]);
    expect(run.state.phase).toBe('open');
    expect(run.rejections).toHaveLength(0);
  });

  it('counts the next genuine blink after the eye reopens', () => {
    // The cost of the rule is exactly one unverifiable blink. Everything after
    // it is observed end to end and counts normally.
    const afterLoss = feed([
      [0, 0.1],
      [20, null],
      [40, 0.9],
      [60, 0.9],
      [200, 0.1], // not counted: never saw it close
    ]);
    expect(afterLoss.events).toHaveLength(0);

    const later = feed(blink(1_000, 200), afterLoss.state);
    expect(later.events).toHaveLength(1);
  });

  it('is not defeated by a dropout that repeats', () => {
    let state = createBlinkDetectorState();
    let total = 0;
    for (let cycle = 0; cycle < 10; cycle += 1) {
      const base = cycle * 1_000;
      const run = feed(
        [
          [base, 0.1],
          [base + 20, null],
          [base + 40, 0.9],
          [base + 60, 0.9],
          [base + 200, 0.1],
        ],
        state,
      );
      state = run.state;
      total += run.events.length;
    }
    expect(total).toBe(0);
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
