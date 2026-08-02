import { describe, expect, it } from 'vitest';
import { applyBlinkSample, createBlinkDetectorState } from '@core/vision/blinkDetector';
import { defaultEyeBaselineConfig, EyeBaseline } from '@core/vision/eyeOpennessBaseline';
import { EyeSignalProcessor } from '@core/vision/eyeSignalProcessor';

/**
 * The reported field failure: blink detection worked, the count reached
 * twenty-six, and it then stopped for good. Ending the session and starting
 * another did not restore it, and neither did quitting the application and
 * restarting the dev server.
 *
 * ## What was actually happening
 *
 * `EyeBaseline` withholds a reading from its history while that reading has sat
 * at closure level for longer than a blink, so a long closure cannot redefine
 * "open" as "shut". Whether a reading counts as elevated is decided by
 * normalising it against the baseline — the same baseline the freeze is holding
 * still. Nothing could therefore end the freeze except a reading below the
 * threshold, and no such reading could be recorded while it held.
 *
 * A user who learns a baseline looking at the camera and then adopts their
 * normal posture — eyes on a screen below it, where the upper lid rides lower
 * and the blendshape score rests higher — sits above that threshold for as long
 * as they keep working. The eye is scored as permanently closed. No closure ever
 * completes, so no blink is ever counted.
 *
 * That is why nothing recovered it. Restarting rebuilds every object, and every
 * fresh baseline re-latches within seconds of its two-second warm-up, because
 * the posture that causes it is the posture the user works in.
 *
 * ## What these tests fix in place
 *
 * That detection survives the transition, and that it survives it again after a
 * session boundary and after a restart. Synthetic blendshape scores throughout;
 * no imagery exists in this repository or is needed, because everything
 * downstream of MediaPipe is a function of two numbers per frame.
 */

const SAMPLE_MS = 1000 / 15;

/** Resting blendshape score facing the camera, and looking at a screen below it. */
const FACING_CAMERA = 0.05;
const GAZE_ON_SCREEN = 0.6;
const EYE_SHUT = 0.97;

/** Drives one run of the pipeline downstream of MediaPipe. */
class Run {
  private readonly signal = new EyeSignalProcessor();
  private detector = createBlinkDetectorState();
  private at = 0;
  blinks = 0;

  /** Holds a resting score for `count` samples. */
  hold(score: number, count: number): void {
    for (let index = 0; index < count; index += 1) {
      this.step(score);
    }
  }

  /** One unmistakable blink: ~267 ms shut, then back to `resting`. */
  blink(resting: number): void {
    for (let index = 0; index < 4; index += 1) this.step(EYE_SHUT);
    for (let index = 0; index < 8; index += 1) this.step(resting);
  }

  /** What `BlinkPipeline.start` does between sessions: same objects, cleared. */
  beginNewSession(): void {
    this.signal.reset();
    this.detector = createBlinkDetectorState();
    this.blinks = 0;
  }

  private step(score: number): void {
    const processed = this.signal.observe({ faceFound: true, left: score, right: score }, this.at);
    const step = applyBlinkSample(this.detector, {
      timestampMs: this.at,
      openness: processed.assessment.openness,
    });
    this.detector = step.state;
    if (step.event !== null) this.blinks += 1;
    this.at += SAMPLE_MS;
  }
}

describe('the reported wedge: counting stops and never resumes', () => {
  it('keeps counting after the user settles into their working posture', () => {
    const run = new Run();

    // Facing the camera while the session starts, blinking normally.
    run.hold(FACING_CAMERA, 60);
    for (let index = 0; index < 10; index += 1) run.blink(FACING_CAMERA);
    expect(run.blinks).toBeGreaterThanOrEqual(8);

    // Gaze drops to the screen and stays there for twenty seconds.
    const beforeGazeChange = run.blinks;
    run.hold(GAZE_ON_SCREEN, 300);

    // Twenty more blinks from that posture. This is where the count froze.
    for (let index = 0; index < 20; index += 1) run.blink(GAZE_ON_SCREEN);
    expect(run.blinks - beforeGazeChange).toBeGreaterThanOrEqual(18);
  });

  it('counts from the new posture without ever having faced the camera', () => {
    // The user never looks at the lens at all — they open the app and work.
    // There is no "good" baseline to fall back on, so this fails differently
    // from the case above and has to be pinned separately.
    const run = new Run();
    run.hold(GAZE_ON_SCREEN, 60);
    for (let index = 0; index < 20; index += 1) run.blink(GAZE_ON_SCREEN);

    expect(run.blinks).toBeGreaterThanOrEqual(18);
  });

  it('recovers on a new session started in the wedging posture', () => {
    // The exact reported sequence: a session that stopped counting, ended, and
    // followed by another that also counted nothing.
    const run = new Run();
    run.hold(FACING_CAMERA, 60);
    run.hold(GAZE_ON_SCREEN, 300);

    run.beginNewSession();
    run.hold(GAZE_ON_SCREEN, 60);
    for (let index = 0; index < 20; index += 1) run.blink(GAZE_ON_SCREEN);

    expect(run.blinks).toBeGreaterThanOrEqual(18);
  });

  it('recovers across a restart, which rebuilds every object', () => {
    const before = new Run();
    before.hold(FACING_CAMERA, 60);
    before.hold(GAZE_ON_SCREEN, 300);

    // A restart is not a reset of anything shared — there is no module-level
    // state here — so this asserts the plainer fact that the failure was never
    // stored anywhere, and a rebuilt pipeline behaves correctly from cold.
    const after = new Run();
    after.hold(GAZE_ON_SCREEN, 60);
    for (let index = 0; index < 20; index += 1) after.blink(GAZE_ON_SCREEN);

    expect(after.blinks).toBeGreaterThanOrEqual(18);
  });

  it('counts across several posture changes in one session', () => {
    /**
     * The nine-gaze-position acceptance trial in miniature: the detector must
     * not spend itself on the first change and stay broken for the rest.
     *
     * Each posture is held for one history window before blinking, because that
     * is the adaptation bound the design actually offers and the bound the
     * physical protocol has to respect. A change large enough to read as a
     * closure re-learns in about four seconds; one that lands just under that
     * level gets no help from re-learning and waits out the quantile instead,
     * which takes about sixteen. Neither is permanent, which is the whole point
     * — but a tester who blinks six seconds after moving will legitimately see
     * a low count, and that is a limitation rather than a fault.
     */
    const run = new Run();
    run.hold(FACING_CAMERA, 60);

    for (const resting of [0.05, 0.35, 0.6, 0.2, 0.55, 0.4]) {
      run.hold(resting, defaultEyeBaselineConfig.historySamples);
      const before = run.blinks;
      for (let index = 0; index < 5; index += 1) run.blink(resting);
      expect(run.blinks - before).toBeGreaterThanOrEqual(4);
    }
  });

  it('is degraded but never dead while a posture change is still settling', () => {
    // The bound on the worst case above, pinned so a regression that turns the
    // lag back into a wedge is caught. A change to a level just below the
    // re-learn threshold is the slowest route the estimator has.
    const run = new Run();
    run.hold(0.2, 300);
    run.hold(0.55, 180); // twelve seconds: mid-adaptation

    const before = run.blinks;
    for (let index = 0; index < 20; index += 1) run.blink(0.55);

    expect(run.blinks - before).toBeGreaterThan(0);
  });
});

describe('the baseline re-learns instead of freezing for ever', () => {
  const hold = (baseline: EyeBaseline, raw: number, count: number, startMs: number): number => {
    let at = startMs;
    for (let index = 0; index < count; index += 1) {
      baseline.observe(raw, at);
      at += SAMPLE_MS;
    }
    return at;
  };

  it('follows a resting level that rises above the freeze threshold', () => {
    const eye = new EyeBaseline();
    const after = hold(eye, FACING_CAMERA, 60, 0);
    expect(eye.baseline() ?? 1).toBeLessThan(0.1);

    hold(eye, GAZE_ON_SCREEN, defaultEyeBaselineConfig.historySamples * 2, after);

    expect(eye.isFrozen).toBe(false);
    expect(eye.baseline() ?? 0).toBeGreaterThan(0.4);
    expect(eye.normalise(GAZE_ON_SCREEN) ?? 1).toBeLessThan(
      defaultEyeBaselineConfig.freezeAboveNormalised,
    );
  });

  it('still refuses to learn from a closure of ordinary length', () => {
    const eye = new EyeBaseline();
    const after = hold(eye, FACING_CAMERA, 60, 0);
    const learned = eye.baseline();

    hold(eye, EYE_SHUT, 5, after); // ~330 ms

    expect(eye.baseline()).toBe(learned);
  });
});
