import type { CalibrationStatus } from '@core/vision/calibrationState';
import { calibrationBlocksCameraSignals } from '@core/vision/calibrationState';

/**
 * Whether the user's screen behaviour is drifting, and whether to say anything.
 *
 * ## What this replaces
 *
 * A fixed timer, and the idea of a single "visual load score". The timer was
 * honest but blunt — it fires at the same minute whatever the user is doing.
 * The score was worse: one number implying a measured quantity that does not
 * exist, hiding which input produced it, and reading as a health metric.
 *
 * This produces a named state and the list of factors that caused it. Every
 * factor names its own input and the number behind it, so the interface can
 * always answer "why am I being told this?" with the actual reason rather than
 * a rephrasing of the conclusion.
 *
 * An internal numeric total does exist, because bands have to come from
 * somewhere. It is deliberately not exported to the interface: it is an
 * implementation detail of the banding, not a measurement of the user.
 *
 * ## What it is not
 *
 * Not a measure of eye health, fatigue, or strain. Every input is either a
 * clock or an observation of screen behaviour, and the states describe an
 * *activity pattern*. See `docs/product-boundaries.md`.
 *
 * Pure and dependency-free: no clock, no storage, no camera.
 */

export type RecoveryState =
  /** Nothing worth acting on. */
  | 'normal'
  /** Drifting, but not enough to interrupt for. */
  | 'load-building'
  /** Enough has accumulated that a recovery action is worth offering. */
  | 'recovery-recommended'
  /**
   * Recovery has been recommended repeatedly without the pattern resolving.
   * Feeds the persistent-symptom guidance, and nothing else — in particular it
   * is never presented as a finding about the user's eyes.
   */
  | 'persistent-pattern'
  /**
   * Nothing to reason from at all: no active session and no usable camera
   * signal. Note this is *not* the state for "camera unavailable" on its own —
   * time-based reasoning continues perfectly well without a camera, and
   * reporting otherwise would make the product look broken whenever the user
   * chose Privacy Mode.
   */
  | 'signal-unavailable';

export type RecoveryFactorCode =
  | 'continuous-near-work'
  | 'blink-completeness-declining'
  | 'long-time-since-blink'
  | 'blink-rate-below-personal-baseline'
  | 'recent-symptom-report'
  | 'repeated-unresolved-recommendations';

export interface RecoveryFactor {
  code: RecoveryFactorCode;
  /** A sentence naming the input and the figure behind it, for the interface. */
  detail: string;
  /** Contribution toward recommending recovery, in `[0, 1]`. */
  weight: number;
  /** True when this factor came from the camera, and so is suppressible. */
  cameraDerived: boolean;
  /**
   * True when the factor rests on a measurement that has never been validated
   * against ground truth.
   *
   * Today this is blink completeness alone. It is computed, reported, and shown
   * in the development diagnostics, but it is **excluded from the total that
   * decides whether to interrupt** and can never be named as the reason for a
   * suggestion. An unvalidated classifier is worth watching; it is not worth
   * interrupting someone's work over, and a user has no way to tell the two
   * apart once a notification has fired.
   *
   * `assessRecovery` enforces this rather than leaving it to callers, so there
   * is no path by which an experimental signal reaches a delivery decision.
   */
  experimental: boolean;
}

/**
 * Everything the evaluation may look at. Every camera-derived field is nullable
 * and null means *not observed* — never "fine". Treating an absent reading as a
 * good one is how a product with the camera switched off would conclude that
 * everything is well.
 */
export interface RecoveryInputs {
  /** False when no session is running, which removes the time-based inputs too. */
  sessionActive: boolean;
  /** Uninterrupted working seconds. Needs no camera. */
  continuousNearWorkSeconds: number;
  calibration: CalibrationStatus;
  /** Share of recent closures classified complete, or null when withheld. */
  completeBlinkShare: number | null;
  /** This user's own established share, once one exists. */
  personalCompleteBlinkShare: number | null;
  /** Seconds since the last confidently detected blink, when known. */
  secondsSinceLastBlink: number | null;
  /** Observed rate, or null when not trustworthy. */
  blinksPerMinute: number | null;
  /** This user's own established rate, once one exists. */
  personalBlinksPerMinute: number | null;
  /** Highest discomfort the user reported recently, 0–10, or null. */
  recentReportedDiscomfort: number | null;
  /**
   * Recommendations in the recent past that were dismissed, or completed
   * without any recovery being observed. The persistence signal.
   */
  unresolvedRecommendations: number;
}

export interface RecoveryThresholds {
  /** Working seconds at which continuous near work starts contributing. */
  nearWorkContributesAfterSeconds: number;
  /** Working seconds at which it contributes its full weight. */
  nearWorkFullWeightAfterSeconds: number;
  /** Relative fall in complete-blink share that counts as a decline. */
  completeBlinkShareRelativeDrop: number;
  /** A gap this long without a blink contributes. */
  longTimeSinceBlinkSeconds: number;
  /** Relative fall in blink rate against the user's own baseline. */
  blinkRateRelativeDrop: number;
  /** Reported discomfort at or above this contributes. */
  reportedDiscomfortAtOrAbove: number;
  /** Total weight at or above which recovery is recommended. */
  recommendAtOrAbove: number;
  /** Total weight below which the state is `normal` rather than building. */
  buildingAbove: number;
  /** Unresolved recommendations at which the pattern counts as persistent. */
  persistentAfterUnresolved: number;
}

export const defaultRecoveryThresholds: RecoveryThresholds = {
  // Twenty minutes to start counting, an hour to count fully. The lower figure
  // is the widely published screen-break convention; the upper one is where an
  // uninterrupted stretch is long by any account. Both are comfort guidance,
  // not clinical thresholds, and they live here so they can be revised.
  nearWorkContributesAfterSeconds: 20 * 60,
  nearWorkFullWeightAfterSeconds: 60 * 60,
  completeBlinkShareRelativeDrop: 0.25,
  longTimeSinceBlinkSeconds: 30,
  blinkRateRelativeDrop: 0.4,
  reportedDiscomfortAtOrAbove: 6,
  /**
   * One strong factor is enough; several weak ones are not.
   *
   * Set from what each factor produces at a level worth acting on rather than
   * picked round: a 60% collapse in complete blinking, a reported discomfort of
   * six out of ten, or about three quarters of an hour of unbroken work each
   * reach it alone. A blink rate below the user's own baseline never does,
   * which is deliberate — rate is the weaker signal and belongs as supporting
   * evidence, not as a trigger.
   *
   * Requiring a total of 1 instead would mean no single observation could ever
   * recommend anything, including the user directly reporting discomfort.
   */
  recommendAtOrAbove: 0.6,
  buildingAbove: 0,
  persistentAfterUnresolved: 3,
};

export interface RecoveryAssessment {
  state: RecoveryState;
  /** Ordered strongest first, so the interface can show the top one or two. */
  factors: RecoveryFactor[];
  /**
   * One sentence naming the causes, ready to show. Composed here rather than in
   * the interface so that what triggers a suggestion and what explains it can
   * never drift apart.
   */
  explanation: string;
  /** True when camera-derived factors were excluded, and why they were. */
  cameraSignalsSuppressed: boolean;
}

/**
 * Evaluates the current state.
 *
 * Camera-derived factors are gated on the calibration status as a group. A
 * baseline that is still warming up, or being rebuilt, produces readings on a
 * scale that does not yet mean anything, and acting on them is how the detector
 * ends up interrupting someone because it briefly mis-measured them.
 */
export function assessRecovery(
  inputs: RecoveryInputs,
  thresholds: RecoveryThresholds = defaultRecoveryThresholds,
): RecoveryAssessment {
  const cameraSignalsSuppressed = calibrationBlocksCameraSignals(inputs.calibration);

  if (!inputs.sessionActive && cameraSignalsSuppressed) {
    return {
      state: 'signal-unavailable',
      factors: [],
      explanation: 'Nothing is being observed right now.',
      cameraSignalsSuppressed,
    };
  }

  const factors: RecoveryFactor[] = [];
  if (inputs.sessionActive) {
    pushIfPresent(factors, nearWorkFactor(inputs, thresholds));
    pushIfPresent(factors, symptomFactor(inputs, thresholds));
  }
  if (!cameraSignalsSuppressed) {
    pushIfPresent(factors, completenessFactor(inputs, thresholds));
    pushIfPresent(factors, timeSinceBlinkFactor(inputs, thresholds));
    pushIfPresent(factors, blinkRateFactor(inputs, thresholds));
  }
  pushIfPresent(factors, persistenceFactor(inputs, thresholds));

  factors.sort((left, right) => right.weight - left.weight);

  // Experimental factors are reported but never counted. Blink completeness has
  // no ground-truth validation in this repository, so it may inform a
  // diagnostics panel and must not decide whether to interrupt someone.
  const decisive = factors.filter((factor) => !factor.experimental);
  const total = decisive.reduce((sum, factor) => sum + factor.weight, 0);

  const state = bandFor(total, inputs, thresholds);
  return {
    state,
    factors,
    explanation: explain(state, decisive),
    cameraSignalsSuppressed,
  };
}

/**
 * The factors that are allowed to justify an interruption: everything that
 * carries weight and is not experimental.
 *
 * Exported so the delivery policy selects its action from the same list the
 * banding used, rather than re-deriving it and risking a suggestion whose stated
 * reason had nothing to do with why it fired.
 */
export function decisiveFactors(assessment: RecoveryAssessment): RecoveryFactor[] {
  return assessment.factors.filter((factor) => !factor.experimental && factor.weight > 0);
}

function bandFor(
  total: number,
  inputs: RecoveryInputs,
  thresholds: RecoveryThresholds,
): RecoveryState {
  if (total < thresholds.recommendAtOrAbove) {
    return total > thresholds.buildingAbove ? 'load-building' : 'normal';
  }
  // Persistence is only meaningful once recovery is being recommended: a run of
  // unresolved prompts that has stopped recurring is history, not a pattern.
  return inputs.unresolvedRecommendations >= thresholds.persistentAfterUnresolved
    ? 'persistent-pattern'
    : 'recovery-recommended';
}

/* ------------------------------------------------------------------ factors */

function nearWorkFactor(
  inputs: RecoveryInputs,
  thresholds: RecoveryThresholds,
): RecoveryFactor | null {
  const { continuousNearWorkSeconds } = inputs;
  if (continuousNearWorkSeconds < thresholds.nearWorkContributesAfterSeconds) {
    return null;
  }
  const span =
    thresholds.nearWorkFullWeightAfterSeconds - thresholds.nearWorkContributesAfterSeconds;
  const over = continuousNearWorkSeconds - thresholds.nearWorkContributesAfterSeconds;
  const weight = clamp01(span <= 0 ? 1 : over / span);
  const minutes = Math.floor(continuousNearWorkSeconds / 60);

  return {
    code: 'continuous-near-work',
    detail: `you have worked for about ${String(minutes)} minutes without a break`,
    weight: round3(Math.max(weight, 0.35)),
    cameraDerived: false,
    experimental: false,
  };
}

function completenessFactor(
  inputs: RecoveryInputs,
  thresholds: RecoveryThresholds,
): RecoveryFactor | null {
  const { completeBlinkShare, personalCompleteBlinkShare } = inputs;
  if (completeBlinkShare === null || personalCompleteBlinkShare === null) {
    return null;
  }
  if (personalCompleteBlinkShare <= 0) {
    return null;
  }
  const drop = (personalCompleteBlinkShare - completeBlinkShare) / personalCompleteBlinkShare;
  if (drop < thresholds.completeBlinkShareRelativeDrop) {
    return null;
  }

  return {
    code: 'blink-completeness-declining',
    detail:
      `fewer of your blinks look complete than usual ` +
      `(${asPercent(completeBlinkShare)} against your typical ${asPercent(personalCompleteBlinkShare)})`,
    weight: round3(clamp01(drop)),
    cameraDerived: true,
    experimental: true,
  };
}

function timeSinceBlinkFactor(
  inputs: RecoveryInputs,
  thresholds: RecoveryThresholds,
): RecoveryFactor | null {
  const seconds = inputs.secondsSinceLastBlink;
  if (seconds === null || seconds < thresholds.longTimeSinceBlinkSeconds) {
    return null;
  }
  return {
    code: 'long-time-since-blink',
    detail: `no blink has been seen for about ${String(Math.floor(seconds))} seconds`,
    weight: round3(clamp01(seconds / (thresholds.longTimeSinceBlinkSeconds * 3))),
    cameraDerived: true,
    experimental: false,
  };
}

function blinkRateFactor(
  inputs: RecoveryInputs,
  thresholds: RecoveryThresholds,
): RecoveryFactor | null {
  const { blinksPerMinute, personalBlinksPerMinute } = inputs;
  if (blinksPerMinute === null || personalBlinksPerMinute === null) {
    return null;
  }
  if (personalBlinksPerMinute <= 0) {
    return null;
  }
  const drop = (personalBlinksPerMinute - blinksPerMinute) / personalBlinksPerMinute;
  if (drop < thresholds.blinkRateRelativeDrop) {
    return null;
  }

  return {
    code: 'blink-rate-below-personal-baseline',
    // Supporting evidence, weighted below completeness on purpose: rate is the
    // metric this product used to lead with, and it is the weaker one.
    detail:
      `you are blinking less than usual ` +
      `(about ${String(blinksPerMinute)} a minute against your typical ` +
      `${String(Math.round(personalBlinksPerMinute))})`,
    weight: round3(clamp01(drop) * 0.6),
    cameraDerived: true,
    experimental: false,
  };
}

function symptomFactor(
  inputs: RecoveryInputs,
  thresholds: RecoveryThresholds,
): RecoveryFactor | null {
  const reported = inputs.recentReportedDiscomfort;
  if (reported === null || reported < thresholds.reportedDiscomfortAtOrAbove) {
    return null;
  }
  return {
    code: 'recent-symptom-report',
    detail: `you recently rated your discomfort at ${String(reported)} out of 10`,
    weight: round3(clamp01(reported / 10)),
    cameraDerived: false,
    experimental: false,
  };
}

function persistenceFactor(
  inputs: RecoveryInputs,
  thresholds: RecoveryThresholds,
): RecoveryFactor | null {
  if (inputs.unresolvedRecommendations < thresholds.persistentAfterUnresolved) {
    return null;
  }
  return {
    code: 'repeated-unresolved-recommendations',
    detail:
      `${String(inputs.unresolvedRecommendations)} recent recovery suggestions have not ` +
      'settled the pattern',
    // Contributes nothing on its own. It escalates a state that other factors
    // have already justified, rather than manufacturing one from history.
    weight: 0,
    cameraDerived: false,
    experimental: false,
  };
}

/* -------------------------------------------------------------- explanation */

function explain(state: RecoveryState, factors: RecoveryFactor[]): string {
  if (state === 'signal-unavailable') {
    return 'Nothing is being observed right now.';
  }
  if (state === 'normal' || factors.length === 0) {
    return 'Your screen habits look steady.';
  }

  // At most two, and the strongest first. A list of five reasons is not an
  // explanation, it is a defence.
  const named = factors
    .filter((factor) => factor.weight > 0)
    .slice(0, 2)
    .map((factor) => factor.detail);
  const because = named.length === 0 ? factors[0]?.detail : named.join(', and ');

  if (state === 'load-building') {
    return `Building up: ${because ?? 'recent activity'}.`;
  }
  if (state === 'persistent-pattern') {
    return `This keeps coming back: ${because ?? 'recent activity'}.`;
  }
  return `Recovery recommended because ${because ?? 'of recent activity'}.`;
}

/* ------------------------------------------------------------------ helpers */

function pushIfPresent(factors: RecoveryFactor[], factor: RecoveryFactor | null): void {
  if (factor !== null) {
    factors.push(factor);
  }
}

function asPercent(value: number): string {
  return `${String(Math.round(value * 100))}%`;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
