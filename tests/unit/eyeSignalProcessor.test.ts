import { describe, expect, it } from 'vitest';
import {
  applyBlinkSample,
  createBlinkDetectorState,
  type BlinkDetectorState,
} from '@core/vision/blinkDetector';
import { EyeBaseline, defaultEyeBaselineConfig } from '@core/vision/eyeOpennessBaseline';
import { EyeSignalProcessor } from '@core/vision/eyeSignalProcessor';

/**
 * These tests reproduce the reported field failure — blinks counted only while
 * the pupils were aimed at the webcam — and pin down the correction.
 *
 * ## What the fixtures are, and what they cannot prove
 *
 * Every input here is a synthetic blendshape score. There is no face imagery in
 * this repository and none is needed: the pipeline downstream of MediaPipe is a
 * function of two numbers per frame, so its behaviour is fully determined by
 * those numbers.
 *
 * What these fixtures **can** prove: that a raised or per-eye-skewed resting
 * score no longer suppresses detection, that the detector cannot wedge shut,
 * and that the false-positive guards still hold.
 *
 * What they **cannot** prove: the actual resting score MediaPipe produces on a
 * real face at a real gaze angle. The fixture values below are chosen to span
 * the range the model can emit, not measured from a person. Whether the real
 * signal falls inside the corrected envelope is a live-testing question, and
 * the diagnostics panel exists to answer it.
 */

const SAMPLE_MS = 1000 / 15;

/**
 * A gaze condition, expressed the way the failure actually manifests: a resting
 * score per eye, plus how high a blink drives each eye above it.
 *
 * `restingLeft`/`restingRight` differ because a head angled toward one side of
 * the screen foreshortens the two eyes differently.
 */
interface GazeCondition {
  name: string;
  restingLeft: number;
  restingRight: number;
  /** Peak score reached at full closure, per eye. */
  peakLeft: number;
  peakRight: number;
}

/**
 * Nine screen positions plus the direct-camera case.
 *
 * The resting values rise for downward gaze because the upper lid follows the
 * eye down, and skew left/right because the near eye is foreshortened. The
 * peaks fall slightly off-axis because a partly turned eye is scored less
 * confidently. These are shapes of the effect, not measurements.
 */
const directAtCamera: GazeCondition = {
  name: 'direct at camera',
  restingLeft: 0.05,
  restingRight: 0.06,
  peakLeft: 0.95,
  peakRight: 0.93,
};

/** The worst case for the reported failure: looking down and to one side. */
const lowerLeft: GazeCondition = {
  name: 'lower-left',
  restingLeft: 0.46,
  restingRight: 0.34,
  peakLeft: 0.85,
  peakRight: 0.82,
};

const gazeConditions: GazeCondition[] = [
  directAtCamera,
  { name: 'screen centre', restingLeft: 0.18, restingRight: 0.2, peakLeft: 0.92, peakRight: 0.9 },
  { name: 'upper-left', restingLeft: 0.12, restingRight: 0.07, peakLeft: 0.9, peakRight: 0.88 },
  { name: 'upper-centre', restingLeft: 0.08, restingRight: 0.08, peakLeft: 0.94, peakRight: 0.92 },
  { name: 'upper-right', restingLeft: 0.07, restingRight: 0.13, peakLeft: 0.88, peakRight: 0.9 },
  { name: 'middle-left', restingLeft: 0.24, restingRight: 0.14, peakLeft: 0.86, peakRight: 0.84 },
  { name: 'middle-right', restingLeft: 0.14, restingRight: 0.25, peakLeft: 0.84, peakRight: 0.86 },
  lowerLeft,
  { name: 'lower-centre', restingLeft: 0.42, restingRight: 0.43, peakLeft: 0.88, peakRight: 0.87 },
  { name: 'lower-right', restingLeft: 0.33, restingRight: 0.47, peakLeft: 0.82, peakRight: 0.85 },
];

interface TrialResult {
  blinks: number;
  goodSamples: number;
  limitedSamples: number;
  /** Counted only after the baseline is established, so warm-up is not blamed on gaze. */
  goodAfterWarmUp: number;
  totalAfterWarmUp: number;
  phases: Set<string>;
}

/**
 * Runs `blinkCount` deliberate blinks one second apart through the full
 * processor-and-detector path, after letting the baseline settle.
 *
 * The closure is 133 ms — two samples at 15 Hz, which is what an ordinary blink
 * looks like at this sampling rate.
 */
function runTrial(
  condition: GazeCondition,
  blinkCount: number,
  options: { settleSeconds?: number; blinkClosureMs?: number } = {},
): TrialResult {
  const processor = new EyeSignalProcessor();
  let detector: BlinkDetectorState = createBlinkDetectorState();
  const phases = new Set<string>();
  let blinks = 0;
  let goodSamples = 0;
  let limitedSamples = 0;
  let goodAfterWarmUp = 0;
  let totalAfterWarmUp = 0;
  let warmedUp = false;
  let now = 0;

  const closureMs = options.blinkClosureMs ?? 133;
  const settleSamples = Math.round(((options.settleSeconds ?? 4) * 1000) / SAMPLE_MS);

  const step = (left: number, right: number): void => {
    const processed = processor.observe({ faceFound: true, left, right }, now);
    if (processed.assessment.quality === 'good') goodSamples += 1;
    if (processed.assessment.quality === 'limited') limitedSamples += 1;

    // The first good sample ends the warm-up. Samples from there on are the
    // ones that answer the question this suite is about: whether *gaze* makes
    // the signal unusable.
    if (processed.assessment.quality === 'good') warmedUp = true;
    if (warmedUp) {
      totalAfterWarmUp += 1;
      if (processed.assessment.quality === 'good') goodAfterWarmUp += 1;
    }

    const advanced = applyBlinkSample(detector, {
      timestampMs: now,
      openness: processed.assessment.openness,
    });
    detector = advanced.state;
    phases.add(detector.phase);
    if (advanced.event !== null) blinks += 1;
    now += SAMPLE_MS;
  };

  for (let index = 0; index < settleSamples; index += 1) {
    step(condition.restingLeft, condition.restingRight);
  }

  for (let index = 0; index < blinkCount; index += 1) {
    const closureSamples = Math.round(closureMs / SAMPLE_MS);
    for (let s = 0; s < closureSamples; s += 1) {
      step(condition.peakLeft, condition.peakRight);
    }
    // Roughly one blink per second, matching the live retest protocol.
    const openSamples = Math.round((1000 - closureMs) / SAMPLE_MS);
    for (let s = 0; s < openSamples; s += 1) {
      step(condition.restingLeft, condition.restingRight);
    }
  }

  return { blinks, goodSamples, limitedSamples, goodAfterWarmUp, totalAfterWarmUp, phases };
}

describe('the reported failure: gaze away from the camera', () => {
  /**
   * The mechanism, stated precisely.
   *
   * The detector reopens an eye only when openness falls to `openAtOrBelow`
   * (0.35). A resting score above that — which downward gaze produces, because
   * the upper lid follows the eye down — means the reopening condition is never
   * met. The first closure therefore never completes, and since the detector
   * cannot leave `closed` while resting above the threshold, no later blink can
   * complete either. The count does not degrade. It stops.
   */
  it('a raised resting score defeats fixed thresholds entirely', () => {
    let detector = createBlinkDetectorState();
    let blinks = 0;
    let now = 0;

    // Raw scores fed straight to the detector, as the pipeline used to do.
    const feed = (openness: number): void => {
      const step = applyBlinkSample(detector, { timestampMs: now, openness });
      detector = step.state;
      if (step.event !== null) blinks += 1;
      now += SAMPLE_MS;
    };

    for (let index = 0; index < 20; index += 1) {
      feed(0.9);
      feed(0.9);
      for (let s = 0; s < 13; s += 1) feed(0.42);
    }

    // Twenty unmistakable closures, none of them counted. Not degraded
    // accuracy — nothing at all, which is exactly what was reported.
    expect(blinks).toBe(0);

    // The second half of the correction, visible here: the detector no longer
    // stays wedged. Before the `sustained` phase existed it could not leave
    // `closed` while the resting value sat above the reopening threshold, so
    // the failure was permanent for the rest of the session. It now re-arms,
    // which is what makes the condition recoverable and diagnosable — though
    // re-arming alone still counts nothing, which is why the baseline
    // correction below is the part that actually fixes the count.
    expect(detector.phase).toBe('open');
  });

  it('counts twenty blinks at every ordinary screen position', () => {
    for (const condition of gazeConditions) {
      const result = runTrial(condition, 20);
      expect(
        result.blinks,
        `${condition.name}: expected 18-22 blinks, got ${String(result.blinks)}`,
      ).toBeGreaterThanOrEqual(18);
      expect(result.blinks).toBeLessThanOrEqual(22);
    }
  });

  it('does not classify ordinary screen gaze as poor signal', () => {
    for (const condition of gazeConditions) {
      const result = runTrial(condition, 5);
      // Measured after warm-up. A few limited samples still occur where the
      // two eyes are mid-blink and briefly disagree, which is a real property
      // of blinking rather than an effect of where the user is looking.
      const ratio = result.goodAfterWarmUp / result.totalAfterWarmUp;
      expect(
        ratio,
        `${condition.name}: ${String(result.goodAfterWarmUp)}/${String(result.totalAfterWarmUp)} good`,
      ).toBeGreaterThan(0.9);
    }
  });

  it('does not make the direct-camera case worse than an off-axis one', () => {
    // Guards against a correction that trades the reported failure for a
    // regression in the case that already worked.
    const direct = runTrial(directAtCamera, 20);
    const lower = runTrial(lowerLeft, 20);
    expect(direct.blinks).toBeGreaterThanOrEqual(18);
    expect(Math.abs(direct.blinks - lower.blinks)).toBeLessThanOrEqual(2);
  });

  it('never wedges the detector shut at any screen position', () => {
    for (const condition of gazeConditions) {
      const result = runTrial(condition, 20);
      expect(result.phases.has('open')).toBe(true);
    }
  });
});

describe('open eyes at any gaze position produce no blinks', () => {
  it('counts nothing during fifteen seconds of steady open-eyed gaze', () => {
    for (const condition of gazeConditions) {
      const processor = new EyeSignalProcessor();
      let detector = createBlinkDetectorState();
      let blinks = 0;

      for (let index = 0; index < Math.round(15_000 / SAMPLE_MS); index += 1) {
        const now = index * SAMPLE_MS;
        // Ordinary sensor jitter around the resting value.
        const jitter = ((index % 7) - 3) * 0.01;
        const processed = processor.observe(
          {
            faceFound: true,
            left: condition.restingLeft + jitter,
            right: condition.restingRight + jitter,
          },
          now,
        );
        const step = applyBlinkSample(detector, {
          timestampMs: now,
          openness: processed.assessment.openness,
        });
        detector = step.state;
        if (step.event !== null) blinks += 1;
      }

      expect(blinks, `${condition.name} produced a false blink`).toBe(0);
    }
  });

  it('does not turn a gaze shift with open eyelids into a blink', () => {
    // The eyes move from the lower-left of the screen to the upper-right over
    // half a second. The lids never close.
    const processor = new EyeSignalProcessor();
    let detector = createBlinkDetectorState();
    let blinks = 0;
    let now = 0;

    for (let index = 0; index < 60; index += 1) {
      const processed = processor.observe({ faceFound: true, left: 0.46, right: 0.34 }, now);
      const step = applyBlinkSample(detector, {
        timestampMs: now,
        openness: processed.assessment.openness,
      });
      detector = step.state;
      if (step.event !== null) blinks += 1;
      now += SAMPLE_MS;
    }

    for (let index = 0; index < 8; index += 1) {
      const progress = index / 7;
      const processed = processor.observe(
        { faceFound: true, left: 0.46 - 0.34 * progress, right: 0.34 - 0.27 * progress },
        now,
      );
      const step = applyBlinkSample(detector, {
        timestampMs: now,
        openness: processed.assessment.openness,
      });
      detector = step.state;
      if (step.event !== null) blinks += 1;
      now += SAMPLE_MS;
    }

    expect(blinks).toBe(0);
  });
});

describe('per-eye handling', () => {
  it('normalises each eye against its own baseline', () => {
    const processor = new EyeSignalProcessor();
    for (let index = 0; index < 60; index += 1) {
      processor.observe({ faceFound: true, left: 0.4, right: 0.1 }, index * SAMPLE_MS);
    }
    const settled = processor.observe({ faceFound: true, left: 0.4, right: 0.1 }, 61 * SAMPLE_MS);

    expect(settled.left.baseline).toBeGreaterThan(0.3);
    expect(settled.right.baseline).toBeLessThan(0.2);
    // Two very different raw scores, both resting: both read as open.
    expect(settled.left.normalised ?? 1).toBeLessThan(0.1);
    expect(settled.right.normalised ?? 1).toBeLessThan(0.1);
    expect(settled.assessment.quality).toBe('good');
  });

  it('refuses the sample when one eye is occluded and the other is not', () => {
    const processor = new EyeSignalProcessor();
    for (let index = 0; index < 60; index += 1) {
      processor.observe({ faceFound: true, left: 0.1, right: 0.1 }, index * SAMPLE_MS);
    }
    // The left eye goes fully closed while the right stays wide open — not a
    // blink, and not a reading worth trusting.
    const result = processor.observe({ faceFound: true, left: 0.95, right: 0.1 }, 61 * SAMPLE_MS);
    expect(result.assessment.quality).toBe('limited');
    expect(result.assessment.reason).toBe('eyes-disagree');
    expect(result.assessment.openness).toBeNull();
  });

  it('a single marginal eye cannot carry a blink on its own', () => {
    const processor = new EyeSignalProcessor();
    let detector = createBlinkDetectorState();
    let blinks = 0;
    let now = 0;

    for (let index = 0; index < 60; index += 1) {
      processor.observe({ faceFound: true, left: 0.1, right: 0.1 }, now);
      now += SAMPLE_MS;
    }
    for (let index = 0; index < 200; index += 1) {
      // Left eye flickers closed repeatedly; right eye never moves.
      const left = index % 4 < 2 ? 0.95 : 0.1;
      const processed = processor.observe({ faceFound: true, left, right: 0.1 }, now);
      const step = applyBlinkSample(detector, {
        timestampMs: now,
        openness: processed.assessment.openness,
      });
      detector = step.state;
      if (step.event !== null) blinks += 1;
      now += SAMPLE_MS;
    }

    expect(blinks).toBe(0);
  });
});

describe('warm-up is reported, not faked', () => {
  it('produces no openness before the baseline exists', () => {
    const processor = new EyeSignalProcessor();
    const first = processor.observe({ faceFound: true, left: 0.1, right: 0.1 }, 0);
    expect(first.assessment.reason).toBe('baseline-warming-up');
    expect(first.assessment.openness).toBeNull();
  });

  it('becomes usable within about three seconds', () => {
    // Two costs stack at the start of a session: the baseline needs
    // `warmUpSamples` readings, and the stability tracker then needs its own
    // window to fill with good ones. Both are bounded and neither is hidden.
    const processor = new EyeSignalProcessor();
    let firstGoodAtMs: number | null = null;

    for (let index = 0; index < 100; index += 1) {
      const now = index * SAMPLE_MS;
      const result = processor.observe({ faceFound: true, left: 0.1, right: 0.1 }, now);
      if (result.assessment.quality === 'good' && firstGoodAtMs === null) {
        firstGoodAtMs = now;
        expect(result.assessment.openness).not.toBeNull();
      }
    }

    expect(firstGoodAtMs).not.toBeNull();
    expect(firstGoodAtMs ?? Infinity).toBeLessThan(3_500);
    // And not instant, which would mean the baseline was being guessed.
    expect(firstGoodAtMs ?? 0).toBeGreaterThanOrEqual(
      defaultEyeBaselineConfig.warmUpSamples * SAMPLE_MS,
    );
  });

  it('cannot emit a blink during warm-up', () => {
    const processor = new EyeSignalProcessor();
    let detector = createBlinkDetectorState();
    let blinks = 0;
    for (let index = 0; index < 10; index += 1) {
      const processed = processor.observe(
        {
          faceFound: true,
          left: index % 2 === 0 ? 0.95 : 0.05,
          right: index % 2 === 0 ? 0.95 : 0.05,
        },
        index * SAMPLE_MS,
      );
      const step = applyBlinkSample(detector, {
        timestampMs: index * SAMPLE_MS,
        openness: processed.assessment.openness,
      });
      detector = step.state;
      if (step.event !== null) blinks += 1;
    }
    expect(blinks).toBe(0);
  });
});

describe('interruption and recovery', () => {
  it('keeps its baseline across a brief dropout', () => {
    const processor = new EyeSignalProcessor();
    for (let index = 0; index < 60; index += 1) {
      processor.observe({ faceFound: true, left: 0.3, right: 0.3 }, index * SAMPLE_MS);
    }
    // Half a second with no face, then straight back.
    for (let index = 0; index < 7; index += 1) {
      processor.observe({ faceFound: false, left: null, right: null }, 4000 + index * SAMPLE_MS);
    }
    const back = processor.observe({ faceFound: true, left: 0.3, right: 0.3 }, 4500);

    expect(back.baselineReset).toBe(false);
    expect(back.left.baseline).not.toBeNull();
  });

  it('discards the baseline after a long absence', () => {
    const processor = new EyeSignalProcessor();
    for (let index = 0; index < 60; index += 1) {
      processor.observe({ faceFound: true, left: 0.3, right: 0.3 }, index * SAMPLE_MS);
    }
    // Away for thirty seconds. Whatever posture produced that baseline is no
    // longer a safe assumption.
    const back = processor.observe({ faceFound: true, left: 0.3, right: 0.3 }, 34_000);
    expect(back.baselineReset).toBe(true);
    expect(back.assessment.reason).toBe('baseline-warming-up');
  });

  it('does not count a blink on the first good sample after face loss', () => {
    const processor = new EyeSignalProcessor();
    let detector = createBlinkDetectorState();
    let blinks = 0;
    let now = 0;

    for (let index = 0; index < 60; index += 1) {
      const processed = processor.observe({ faceFound: true, left: 0.2, right: 0.2 }, now);
      detector = applyBlinkSample(detector, {
        timestampMs: now,
        openness: processed.assessment.openness,
      }).state;
      now += SAMPLE_MS;
    }

    for (let index = 0; index < 30; index += 1) {
      const processed = processor.observe({ faceFound: false, left: null, right: null }, now);
      detector = applyBlinkSample(detector, {
        timestampMs: now,
        openness: processed.assessment.openness,
      }).state;
      now += SAMPLE_MS;
    }

    for (let index = 0; index < 30; index += 1) {
      const processed = processor.observe({ faceFound: true, left: 0.2, right: 0.2 }, now);
      const step = applyBlinkSample(detector, {
        timestampMs: now,
        openness: processed.assessment.openness,
      });
      detector = step.state;
      if (step.event !== null) blinks += 1;
      now += SAMPLE_MS;
    }

    expect(blinks).toBe(0);
  });

  it('produces no usable signal at all while the camera is covered', () => {
    const processor = new EyeSignalProcessor();
    let good = 0;
    for (let index = 0; index < 300; index += 1) {
      const processed = processor.observe(
        { faceFound: false, left: null, right: null },
        index * SAMPLE_MS,
      );
      if (processed.assessment.quality === 'good') good += 1;
    }
    expect(good).toBe(0);
  });

  it('forgets everything on an explicit reset', () => {
    const processor = new EyeSignalProcessor();
    for (let index = 0; index < 60; index += 1) {
      processor.observe({ faceFound: true, left: 0.3, right: 0.3 }, index * SAMPLE_MS);
    }
    processor.reset();
    const first = processor.observe({ faceFound: true, left: 0.3, right: 0.3 }, 10_000);
    expect(first.assessment.reason).toBe('baseline-warming-up');
    expect(first.baselineReset).toBe(false);
  });
});

describe('moving the gaze, not just holding it', () => {
  /**
   * Stationary tests can be passed by a detector that simply re-learns a fixed
   * offset and never has to cope with it changing. Real use is continuous
   * movement across the display, so these drive the transition itself.
   */
  const sweep: GazeCondition[] = gazeConditions.slice(1);

  function runSweep(blinksPerPosition: number, settlePerPositionMs: number): number {
    const processor = new EyeSignalProcessor();
    let detector = createBlinkDetectorState();
    let blinks = 0;
    let now = 0;

    const step = (left: number, right: number): void => {
      const processed = processor.observe({ faceFound: true, left, right }, now);
      const advanced = applyBlinkSample(detector, {
        timestampMs: now,
        openness: processed.assessment.openness,
      });
      detector = advanced.state;
      if (advanced.event !== null) blinks += 1;
      now += SAMPLE_MS;
    };

    // Let the first position settle, or the whole sweep runs inside warm-up.
    for (let index = 0; index < 60; index += 1) {
      const first = sweep[0];
      if (first !== undefined) step(first.restingLeft, first.restingRight);
    }

    for (const condition of sweep) {
      for (let index = 0; index < Math.round(settlePerPositionMs / SAMPLE_MS); index += 1) {
        step(condition.restingLeft, condition.restingRight);
      }
      for (let index = 0; index < blinksPerPosition; index += 1) {
        step(condition.peakLeft, condition.peakRight);
        step(condition.peakLeft, condition.peakRight);
        for (let hold = 0; hold < 13; hold += 1) {
          step(condition.restingLeft, condition.restingRight);
        }
      }
    }

    return blinks;
  }

  it('keeps counting while the gaze moves across the whole screen', () => {
    // Two blinks at each of nine positions, three seconds apart. A detector
    // that only worked once settled would lose most of these.
    const blinks = runSweep(2, 3_000);
    expect(blinks).toBeGreaterThanOrEqual(16);
    expect(blinks).toBeLessThanOrEqual(18);
  });

  it('recovers quickly enough to catch a blink right after a gaze change', () => {
    // The hardest case: the eyes jump to a new position and blink almost
    // immediately, before the baseline has fully followed.
    const blinks = runSweep(1, 500);
    expect(blinks).toBeGreaterThanOrEqual(7);
  });

  it('invents no blinks from gaze movement alone', () => {
    const processor = new EyeSignalProcessor();
    let detector = createBlinkDetectorState();
    let blinks = 0;
    let now = 0;

    const step = (left: number, right: number): void => {
      const processed = processor.observe({ faceFound: true, left, right }, now);
      const advanced = applyBlinkSample(detector, {
        timestampMs: now,
        openness: processed.assessment.openness,
      });
      detector = advanced.state;
      if (advanced.event !== null) blinks += 1;
      now += SAMPLE_MS;
    };

    for (let index = 0; index < 60; index += 1) step(0.08, 0.08);

    // Twenty round trips between the top and the bottom of the screen, eyelids
    // open throughout, each transition taking a third of a second.
    const top = 0.08;
    const bottom = 0.44;
    for (let cycle = 0; cycle < 20; cycle += 1) {
      const from = cycle % 2 === 0 ? top : bottom;
      const to = cycle % 2 === 0 ? bottom : top;
      for (let index = 0; index < 5; index += 1) {
        const value = from + (to - from) * (index / 4);
        step(value, value);
      }
      for (let index = 0; index < 15; index += 1) step(to, to);
    }

    expect(blinks).toBe(0);
  });

  it('does not lose the signal while the gaze is moving', () => {
    const processor = new EyeSignalProcessor();
    let good = 0;
    let total = 0;
    let now = 0;

    for (let index = 0; index < 60; index += 1) {
      processor.observe({ faceFound: true, left: 0.1, right: 0.1 }, now);
      now += SAMPLE_MS;
    }
    for (let cycle = 0; cycle < 10; cycle += 1) {
      for (let index = 0; index < 20; index += 1) {
        // The two eyes move by different amounts, as an angled head produces.
        const progress = index / 19;
        const left = 0.1 + 0.35 * progress;
        const right = 0.1 + 0.2 * progress;
        const result = processor.observe({ faceFound: true, left, right }, now);
        total += 1;
        if (result.assessment.quality === 'good') good += 1;
        now += SAMPLE_MS;
      }
    }

    expect(good / total).toBeGreaterThan(0.9);
  });
});

describe('sustained closure with a raised baseline', () => {
  it('counts at most one blink for a ten-second closure', () => {
    const processor = new EyeSignalProcessor();
    let detector = createBlinkDetectorState();
    let blinks = 0;
    let now = 0;

    for (let index = 0; index < 90; index += 1) {
      const processed = processor.observe({ faceFound: true, left: 0.42, right: 0.43 }, now);
      detector = applyBlinkSample(detector, {
        timestampMs: now,
        openness: processed.assessment.openness,
      }).state;
      now += SAMPLE_MS;
    }

    for (let index = 0; index < Math.round(10_000 / SAMPLE_MS); index += 1) {
      const processed = processor.observe({ faceFound: true, left: 0.93, right: 0.94 }, now);
      const step = applyBlinkSample(detector, {
        timestampMs: now,
        openness: processed.assessment.openness,
      });
      detector = step.state;
      if (step.event !== null) blinks += 1;
      now += SAMPLE_MS;
    }

    for (let index = 0; index < 30; index += 1) {
      const processed = processor.observe({ faceFound: true, left: 0.42, right: 0.43 }, now);
      const step = applyBlinkSample(detector, {
        timestampMs: now,
        openness: processed.assessment.openness,
      });
      detector = step.state;
      if (step.event !== null) blinks += 1;
      now += SAMPLE_MS;
    }

    expect(blinks).toBeLessThanOrEqual(1);
  });
});

describe('the baseline estimator itself', () => {
  /** Feeds `count` identical readings at the pipeline's sampling cadence. */
  function feedFor(baseline: EyeBaseline, value: number, count: number, startMs = 0): number {
    let now = startMs;
    for (let index = 0; index < count; index += 1) {
      baseline.observe(value, now);
      now += SAMPLE_MS;
    }
    return now;
  }

  it('has no opinion until it has seen enough', () => {
    const baseline = new EyeBaseline();
    baseline.observe(0.2, 0);
    expect(baseline.ready).toBe(false);
    expect(baseline.baseline()).toBeNull();
    expect(baseline.normalise(0.9)).toBeNull();
  });

  it('settles on the resting value, not the average', () => {
    const baseline = new EyeBaseline();
    // Ninety per cent open at 0.30, ten per cent closed at 0.95. The mean would
    // be about 0.37; the resting value is what matters.
    for (let index = 0; index < 200; index += 1) {
      baseline.observe(index % 10 === 0 ? 0.95 : 0.3, index * SAMPLE_MS);
    }
    expect(baseline.baseline()).toBeGreaterThanOrEqual(0.28);
    expect(baseline.baseline()).toBeLessThanOrEqual(0.33);
  });

  it('is not dragged upward by a closure of any plausible length', () => {
    const baseline = new EyeBaseline();
    const after = feedFor(baseline, 0.2, 300);
    // Two seconds shut — four times the longest closure the detector will
    // accept as a blink, and the whole span the freeze exists to cover.
    feedFor(baseline, 0.95, 30, after);
    expect(baseline.baseline() ?? 1).toBeLessThan(0.3);
  });

  it('re-learns rather than freezing for ever when a closure never ends', () => {
    /**
     * A closure that outlasts every plausible blink is ambiguous: the eye may
     * be shut, or the resting level may simply have moved. The estimator cannot
     * tell, and the two used to be resolved by refusing to learn indefinitely.
     *
     * That refusal cannot correct itself. `isFrozen` is decided by normalising
     * against the baseline the freeze is holding still, so the readings that
     * would end the freeze are exactly the ones it discards. It is the reason a
     * detector that had counted twenty-six blinks stopped counting for the rest
     * of the run and did not recover across sessions or restarts.
     */
    const baseline = new EyeBaseline();
    const after = feedFor(baseline, 0.2, 300);
    feedFor(baseline, 0.95, 900, after); // sixty seconds

    expect(baseline.isFrozen).toBe(false);
    expect(baseline.normalise(0.95) ?? 1).toBeLessThan(
      defaultEyeBaselineConfig.freezeAboveNormalised,
    );
  });

  it('does not turn a sustained closure into a blink when the eye reopens', () => {
    // The cost of re-learning, and the bound on it. Once the shut eye has been
    // adopted as the resting level, reopening reads *below* that level — which
    // clamps to zero, not to a closure. No closed-then-open cycle occurs, so
    // there is nothing for the detector to count.
    const baseline = new EyeBaseline();
    const after = feedFor(baseline, 0.2, 300);
    const shut = feedFor(baseline, 0.95, 900, after);

    expect(baseline.normalise(0.2)).toBe(0);

    // The open state is then reclaimed within a bounded, stated time rather
    // than over a whole history window. The bound is the quantile itself: open
    // readings become the baseline once they are a fifth of the history, which
    // at this sampling rate is four seconds. That is the price of re-learning,
    // and it is paid only after a closure nobody blinks through anyway.
    feedFor(baseline, 0.2, 60, shut);
    expect(baseline.baseline() ?? 1).toBeLessThan(0.3);
    expect(baseline.normalise(0.95) ?? 0).toBeGreaterThan(0.5);
  });

  it('emits no blink across a sustained closure and its recovery', () => {
    // The whole span, driven through the detector rather than reasoned about:
    // twenty seconds open, sixty shut, then open again. A sustained closure is
    // not a blink, and neither is the re-learning that follows it.
    const processor = new EyeSignalProcessor();
    let detector = createBlinkDetectorState();
    let now = 0;
    let blinks = 0;

    const feed = (score: number, count: number): void => {
      for (let index = 0; index < count; index += 1) {
        const processed = processor.observe({ faceFound: true, left: score, right: score }, now);
        const step = applyBlinkSample(detector, {
          timestampMs: now,
          openness: processed.assessment.openness,
        });
        detector = step.state;
        if (step.event !== null) blinks += 1;
        now += SAMPLE_MS;
      }
    };

    feed(0.2, 300);
    feed(0.95, 900);
    feed(0.2, 300);

    expect(blinks).toBe(0);
  });

  it('resumes learning as soon as the eye opens again', () => {
    const baseline = new EyeBaseline();
    let now = feedFor(baseline, 0.2, 300);
    // Long enough to be frozen, short enough not to have re-learned yet.
    now = feedFor(baseline, 0.95, 15, now);
    expect(baseline.isFrozen).toBe(true);

    baseline.observe(0.2, now);
    expect(baseline.isFrozen).toBe(false);
  });

  it('freezes for exactly the window that protects a closure, and no longer', () => {
    const baseline = new EyeBaseline();
    const start = feedFor(baseline, 0.2, 300);

    // Just inside the protected window: withholding, so the history is intact.
    const held = feedFor(baseline, 0.95, 20, start);
    expect(baseline.isFrozen).toBe(true);
    expect(baseline.baseline() ?? 1).toBeLessThan(0.3);

    // Past it: the elevation is no longer read as a closure.
    feedFor(baseline, 0.95, 30, held);
    expect(baseline.isFrozen).toBe(false);
  });

  it('still folds an ordinary blink into the history', () => {
    // The freeze must not exclude normal closures, or the history would only
    // ever contain open readings and stop describing the real distribution.
    const baseline = new EyeBaseline();
    const after = feedFor(baseline, 0.2, 300);
    const before = baseline.sampleCount;
    feedFor(baseline, 0.95, 3, after); // two hundred milliseconds

    expect(baseline.isFrozen).toBe(false);
    expect(baseline.sampleCount).toBe(before);
  });

  it('does not let one mis-scored eye stop detection for the whole run', () => {
    // One eye scored high for a long stretch — a hand, hair, a reflection, or
    // simply an off-axis head position that foreshortens it.
    //
    // The eye must not stay pinned at closure level indefinitely. While it is,
    // the two eyes disagree by more than the asymmetry limit, every sample is
    // graded `limited`, and the pipeline counts nothing and accrues no usable
    // observation time — for as long as the posture holds.
    const processor = new EyeSignalProcessor();
    let now = 0;
    for (let index = 0; index < 300; index += 1) {
      processor.observe({ faceFound: true, left: 0.15, right: 0.15 }, now);
      now += SAMPLE_MS;
    }

    let last = processor.observe({ faceFound: true, left: 0.9, right: 0.15 }, now);
    for (let index = 0; index < 600; index += 1) {
      now += SAMPLE_MS;
      last = processor.observe({ faceFound: true, left: 0.9, right: 0.15 }, now);
    }

    expect(last.assessment.quality).toBe('good');
    expect(last.assessment.reason).not.toBe('eyes-disagree');
  });

  it('follows a change of posture within its window', () => {
    const baseline = new EyeBaseline();
    const after = feedFor(baseline, 0.1, 300);
    feedFor(baseline, 0.45, 300, after);
    expect(baseline.baseline() ?? 0).toBeGreaterThan(0.4);
  });

  it('follows a posture change even when it crosses the closure level', () => {
    // Moving from 0.1 to 0.44 normalises above the freeze level at first. The
    // freeze must not lock the baseline to the old posture for ever.
    const baseline = new EyeBaseline();
    const after = feedFor(baseline, 0.1, 300);
    feedFor(baseline, 0.44, 600, after);
    expect(baseline.baseline() ?? 0).toBeGreaterThan(0.35);
  });

  it('clamps normalised values into zero and one', () => {
    const baseline = new EyeBaseline();
    feedFor(baseline, 0.4, 100);
    expect(baseline.normalise(0.1)).toBe(0);
    expect(baseline.normalise(1)).toBeLessThanOrEqual(1);
  });

  it('will not amplify noise when the eye reads as permanently shut', () => {
    // A baseline near 1 would leave almost no headroom; the floor stops a
    // fraction of a point of jitter from reading as a full closure.
    const baseline = new EyeBaseline();
    feedFor(baseline, 0.99, 100);
    expect(baseline.normalise(1)).toBeLessThanOrEqual(0.1);
  });

  it('starts over cleanly', () => {
    const baseline = new EyeBaseline();
    feedFor(baseline, 0.4, 100);
    baseline.reset();
    expect(baseline.ready).toBe(false);
    expect(baseline.sampleCount).toBe(0);
    expect(baseline.isFrozen).toBe(false);
  });
});

describe('the baseline is only taught by valid observations', () => {
  it('learns nothing while there is no face', () => {
    const processor = new EyeSignalProcessor();
    for (let index = 0; index < 300; index += 1) {
      processor.observe({ faceFound: false, left: null, right: null }, index * SAMPLE_MS);
    }
    const first = processor.observe({ faceFound: true, left: 0.2, right: 0.2 }, 30_000);
    // Still warming up: three hundred blind samples taught it nothing.
    expect(first.assessment.reason).toBe('baseline-warming-up');
  });

  it('learns nothing from an out-of-range or non-finite score', () => {
    const processor = new EyeSignalProcessor();
    for (let index = 0; index < 200; index += 1) {
      processor.observe({ faceFound: true, left: Number.NaN, right: 1.6 }, index * SAMPLE_MS);
    }
    const first = processor.observe({ faceFound: true, left: 0.2, right: 0.2 }, 20_000);
    expect(first.assessment.reason).toBe('baseline-warming-up');
  });

  it('reports a frozen baseline rather than hiding it', () => {
    const processor = new EyeSignalProcessor();
    let now = 0;
    for (let index = 0; index < 300; index += 1) {
      processor.observe({ faceFound: true, left: 0.2, right: 0.2 }, now);
      now += SAMPLE_MS;
    }
    // Inside the window where readings are withheld from the history — long
    // enough to be frozen, short enough that the level has not yet been adopted
    // as the new resting state.
    let last = processor.observe({ faceFound: true, left: 0.95, right: 0.95 }, now);
    for (let index = 0; index < 20; index += 1) {
      now += SAMPLE_MS;
      last = processor.observe({ faceFound: true, left: 0.95, right: 0.95 }, now);
    }

    expect(last.left.baselineFrozen).toBe(true);
    expect(last.right.baselineFrozen).toBe(true);
  });
});
