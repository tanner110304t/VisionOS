import { describeCalibration, type CalibrationSnapshot } from '@core/vision/calibrationState';
import {
  defaultEyeBaselineConfig,
  EyeBaseline,
  type EyeBaselineConfig,
} from '@core/vision/eyeOpennessBaseline';
import {
  combineNormalisedEyes,
  defaultSignalQualityThresholds,
  SignalStabilityTracker,
  unusableSample,
  validateRawScores,
  type RawEyeScores,
  type SampleAssessment,
  type SignalQualityThresholds,
} from '@core/vision/signalQuality';

/**
 * Turns raw blendshape scores into an openness reading the detector can trust.
 *
 * One object owns the whole conversion — validity, per-eye baselines,
 * cross-eye agreement, and recent stability — because those steps have to
 * happen in that order and share state. Splitting them across the pipeline is
 * how the ordering bug that motivated this module arose in the first place:
 * eye agreement was judged on raw scores, before either eye had been placed on
 * a common footing.
 *
 * Pure of the DOM and of MediaPipe, so the full off-axis behaviour is testable
 * from numbers alone.
 */

export interface EyeReading {
  /** The score as the model reported it. */
  raw: number | null;
  /** This eye's current open baseline, or null while warming up. */
  baseline: number | null;
  /** Closure evidence relative to that baseline. */
  normalised: number | null;
  /** True while this eye's readings are being withheld from its own baseline. */
  baselineFrozen: boolean;
}

export interface ProcessedSample {
  assessment: SampleAssessment;
  left: EyeReading;
  right: EyeReading;
  recentGoodRatio: number;
  /** True when the baselines were discarded on this sample. Diagnostics only. */
  baselineReset: boolean;
}

export interface EyeSignalProcessorConfig {
  baseline: EyeBaselineConfig;
  quality: SignalQualityThresholds;
  /**
   * How long the signal may be absent before the baselines are thrown away.
   *
   * A short dropout — a hand passing the lens, one bad frame — should not cost
   * the history, or every recovery would begin with a warm-up. A long absence
   * is different: the user has probably moved, and a baseline learned from the
   * old posture would be wrong in a way that silently distorts every reading
   * after it.
   */
  maximumSignalGapMs: number;
}

export const defaultEyeSignalProcessorConfig: EyeSignalProcessorConfig = {
  baseline: defaultEyeBaselineConfig,
  quality: defaultSignalQualityThresholds,
  maximumSignalGapMs: 5_000,
};

const absentEye: EyeReading = {
  raw: null,
  baseline: null,
  normalised: null,
  baselineFrozen: false,
};

export class EyeSignalProcessor {
  private readonly left: EyeBaseline;
  private readonly right: EyeBaseline;
  private readonly stability: SignalStabilityTracker;
  private lastValidAtMs: number | null = null;

  /**
   * Whether both baselines have ever been ready in this run.
   *
   * Distinguishes the first warm-up of a session from a rebuild after a
   * discontinuity. Both look identical from the estimator's point of view — no
   * history, collecting samples — but they mean different things to the user:
   * one is the product starting up, the other is it recovering from something.
   */
  private hasEverBeenReady = false;
  private relearning = false;

  constructor(private readonly config: EyeSignalProcessorConfig = defaultEyeSignalProcessorConfig) {
    this.left = new EyeBaseline(config.baseline);
    this.right = new EyeBaseline(config.baseline);
    this.stability = new SignalStabilityTracker(config.quality);
  }

  observe(scores: RawEyeScores, timestampMs: number): ProcessedSample {
    const validation = validateRawScores(scores);

    if (!validation.usable) {
      const assessment = this.stability.observe(unusableSample(validation.reason));
      return {
        assessment,
        left: absentEye,
        right: absentEye,
        recentGoodRatio: this.stability.recentGoodRatio(),
        baselineReset: false,
      };
    }

    // A long blind interval invalidates the pose the baselines describe.
    const gapMs = this.lastValidAtMs === null ? 0 : timestampMs - this.lastValidAtMs;
    const baselineReset = gapMs > this.config.maximumSignalGapMs;
    if (baselineReset) {
      this.left.reset();
      this.right.reset();
    }
    this.lastValidAtMs = timestampMs;

    const wasReady = this.left.ready && this.right.ready;
    this.left.observe(validation.left, timestampMs);
    this.right.observe(validation.right, timestampMs);

    // A baseline that had settled and is now warming up again is rebuilding,
    // whether that was forced here by a signal gap or inside the estimator by a
    // resting level that outlasted any closure. Both are discontinuities and the
    // user experiences them identically, so they are reported identically.
    const isReady = this.left.ready && this.right.ready;
    if (isReady) {
      this.hasEverBeenReady = true;
      this.relearning = false;
    } else if (wasReady || this.hasEverBeenReady) {
      this.relearning = true;
    }

    const leftNormalised = this.left.normalise(validation.left);
    const rightNormalised = this.right.normalise(validation.right);

    const assessment = this.stability.observe(
      combineNormalisedEyes(leftNormalised, rightNormalised, this.config.quality),
    );

    return {
      assessment,
      left: {
        raw: validation.left,
        baseline: this.left.baseline(),
        normalised: leftNormalised,
        baselineFrozen: this.left.isFrozen,
      },
      right: {
        raw: validation.right,
        baseline: this.right.baseline(),
        normalised: rightNormalised,
        baselineFrozen: this.right.isFrozen,
      },
      recentGoodRatio: this.stability.recentGoodRatio(),
      baselineReset,
    };
  }

  /**
   * Returns the processor to its initial state.
   *
   * Called when the pipeline starts and after any discontinuity the caller
   * treats as a fresh beginning — a new session, a camera that was released and
   * reopened. Everything learned about the previous run is dropped, because
   * carrying it across would attribute one posture's baseline to another.
   */
  reset(): void {
    this.left.reset();
    this.right.reset();
    this.stability.reset();
    this.lastValidAtMs = null;
    this.hasEverBeenReady = false;
    this.relearning = false;
  }

  /**
   * What the estimator currently knows about this user's open eye.
   *
   * Reported rather than inferred by the caller, because the facts it rests on
   * — whether each baseline exists, whether one was just discarded, how steady
   * the recent signal has been — live here and nowhere else.
   */
  calibration(): CalibrationSnapshot {
    return describeCalibration(
      {
        hasValidObservation: this.lastValidAtMs !== null,
        leftReady: this.left.ready,
        rightReady: this.right.ready,
        relearning: this.relearning,
        recentGoodRatio: this.stability.recentGoodRatio(),
      },
      Math.min(this.left.warmUpProgress, this.right.warmUpProgress),
    );
  }

  /**
   * Throws away everything learned and starts over.
   *
   * Semantically identical to `reset` today, and named separately on purpose:
   * this one is the user pressing a button because the readings look wrong, and
   * it is the escape hatch that stops a bad baseline being permanent. Keeping it
   * distinct means the two callers can diverge later — a manual reset might
   * reasonably clear more, or log — without one silently changing the other.
   */
  recalibrate(): void {
    this.reset();
  }
}
