/**
 * What the detector currently knows about *this* user's normal open eye.
 *
 * ## Why a visible state at all
 *
 * The per-eye baselines in `eyeOpennessBaseline.ts` are the scale every other
 * reading is expressed against, and until they have settled, every number
 * downstream is meaningless. That was previously invisible: the interface
 * showed a blink count of zero during warm-up, which is indistinguishable from
 * a user who is not blinking, and indistinguishable again from a detector that
 * has broken. Three different situations, one display.
 *
 * A named calibration status separates them, and gives the user something to do
 * about the one case that needs action.
 *
 * ## Not a clinical measurement
 *
 * "Calibrated" here means the estimator has enough recent readings to express
 * new ones on a stable scale. It says nothing about whether the user's eyes are
 * normal, healthy, or comparable to anyone else's, and no copy derived from it
 * may suggest otherwise. There is no population reference in this product and
 * there is not going to be one.
 *
 * Pure and dependency-free.
 */

export type CalibrationStatus =
  /** No usable observation yet — camera off, no face, or nothing valid so far. */
  | 'not-started'
  /** Collecting readings. Normal for the first seconds of any run. */
  | 'learning'
  /** Enough stable history to express readings against. */
  | 'sufficient'
  /**
   * A baseline exists but the signal behind it is poor enough that readings
   * taken against it should be treated as indicative only.
   */
  | 'low-confidence'
  /**
   * The estimator threw its history away and is rebuilding it, because the
   * posture it described stopped applying — a long blind interval, or a resting
   * level that stayed elevated for longer than any closure. Expected after a
   * change of position; persistent means something is wrong.
   */
  | 'recalibrating';

export interface CalibrationInputs {
  /** True once at least one valid pair of eye readings has been seen. */
  hasValidObservation: boolean;
  /** Whether each eye has enough history for its baseline to exist. */
  leftReady: boolean;
  rightReady: boolean;
  /** True on and shortly after a baseline reset. */
  relearning: boolean;
  /** Proportion of recent samples graded good. */
  recentGoodRatio: number;
}

export interface CalibrationSnapshot {
  status: CalibrationStatus;
  /**
   * How far through warm-up the slower eye is, in `[0, 1]`. Null once the
   * status is no longer `learning`, because progress toward a finished thing is
   * not a meaningful number.
   */
  progress: number | null;
  /** One sentence the interface can show without composing its own. */
  explanation: string;
  /** True when a manual reset is the sensible next step for the user. */
  manualResetSuggested: boolean;
}

export interface CalibrationThresholds {
  /** Good-sample ratio below which an existing baseline is only indicative. */
  lowConfidenceBelowGoodRatio: number;
}

export const defaultCalibrationThresholds: CalibrationThresholds = {
  // Matches the stability tracker's own floor for trusting a run of samples, so
  // the calibration status and the per-sample grade cannot disagree.
  lowConfidenceBelowGoodRatio: 0.6,
};

/**
 * Derives the status from what the estimator can currently report.
 *
 * Order matters and is not arbitrary. Relearning outranks everything because a
 * baseline being rebuilt is not a baseline; absence of any observation outranks
 * warm-up because there is nothing to warm up from; and low confidence is only
 * meaningful once a baseline exists to be unconfident about.
 */
export function describeCalibration(
  inputs: CalibrationInputs,
  warmUpProgress: number,
  thresholds: CalibrationThresholds = defaultCalibrationThresholds,
): CalibrationSnapshot {
  if (inputs.relearning) {
    return {
      status: 'recalibrating',
      progress: null,
      explanation:
        'Learning your eyes again after a change of position. Blink figures pause for a few seconds.',
      manualResetSuggested: false,
    };
  }

  if (!inputs.hasValidObservation) {
    return {
      status: 'not-started',
      progress: null,
      explanation: 'Waiting for a clear view of your eyes.',
      manualResetSuggested: false,
    };
  }

  if (!inputs.leftReady || !inputs.rightReady) {
    return {
      status: 'learning',
      progress: clamp01(warmUpProgress),
      explanation: 'Learning what your eyes look like when they are open.',
      manualResetSuggested: false,
    };
  }

  if (inputs.recentGoodRatio < thresholds.lowConfidenceBelowGoodRatio) {
    return {
      status: 'low-confidence',
      // The user can act on this one, and a stale baseline learned in worse
      // conditions is exactly the case a manual reset is for.
      manualResetSuggested: true,
      progress: null,
      explanation:
        'Your eyes are readable but the view keeps changing, so blink figures are indicative only. ' +
        'Better lighting or a steadier position usually fixes it.',
    };
  }

  return {
    status: 'sufficient',
    progress: null,
    explanation: 'Calibrated to your eyes in this position.',
    manualResetSuggested: false,
  };
}

/** True while readings taken against this baseline should not be acted on. */
export function calibrationBlocksCameraSignals(status: CalibrationStatus): boolean {
  return status === 'not-started' || status === 'learning' || status === 'recalibrating';
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  if (value > 1) return 1;
  return value;
}
