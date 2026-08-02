/**
 * When to suggest that the user see an eye-care professional.
 *
 * ## The rules are fixed, and that is the point
 *
 * This module is entirely deterministic and its user-facing sentences are
 * constants. No model, no scoring, no generation, no personalisation. The
 * reasons are worth stating plainly:
 *
 * - The output is the one place this product touches on a decision with real
 *   consequences. A wrong "you're fine" is a harm that no amount of local
 *   processing or privacy engineering compensates for.
 * - Fixed strings can be reviewed by a clinician once and then trusted. Copy
 *   assembled at runtime cannot.
 * - Deterministic thresholds can be tested, and are, below.
 *
 * ## What it does not do
 *
 * It does not diagnose, rank conditions, estimate likelihood, or triage. It
 * notices that a pattern the product cannot resolve has continued, and it says
 * that a professional can look at things this software cannot. That is the
 * entire remit, and it is deliberately narrow.
 *
 * Pure and dependency-free.
 */

export type SymptomGuidanceLevel =
  | 'none'
  /** The pattern has continued despite recovery changes. A routine suggestion. */
  | 'routine-examination-suggested'
  /** A pattern that conventional guidance treats as needing prompt attention. */
  | 'prompt-evaluation-suggested';

export interface SymptomGuidance {
  level: SymptomGuidanceLevel;
  /** The exact sentence to show, or null at level `none`. */
  message: string | null;
  /** Machine-readable causes, for history and export. Never shown as prose. */
  reasons: SymptomGuidanceReason[];
}

export type SymptomGuidanceReason =
  | 'recurring-elevated-symptoms'
  | 'repeated-worse-after-recovery'
  | 'persistent-blur'
  | 'red-flag-reported';

/* --------------------------------------------------------------------- copy */

/**
 * Reviewed copy, held as constants so that what a clinician signs off is
 * literally what ships. Changing either string is a product decision.
 */
export const ROUTINE_EXAMINATION_MESSAGE =
  'Your symptoms have continued despite recovery changes. Consider scheduling a comprehensive ' +
  'eye examination. Visual Recovery cannot examine your eyes and does not know what is causing this.';

export const PROMPT_EVALUATION_MESSAGE =
  'Sudden vision changes, significant pain, flashes, new floaters, or marked redness require ' +
  'prompt professional evaluation. Please contact an eye-care professional rather than waiting.';

/* ------------------------------------------------------------------- inputs */

/**
 * The symptom facts the rules use. Deliberately coarse: ratings the user chose
 * and counts of what happened. Free-text notes are never read here — inferring
 * a clinical pattern from prose is exactly the kind of interpretation this
 * module exists to avoid.
 */
export interface SymptomHistoryInput {
  /**
   * Recent check-ins, newest last. Only the ratings are used.
   */
  recentCheckIns: readonly {
    recordedAtMs: number;
    overallDiscomfort: number;
    temporaryBlur: number;
  }[];
  /** Recovery attempts the user completed and then reported as worse. */
  reportedWorseCount: number;
  nowMs: number;
}

/**
 * Answers to the direct questions that conventional guidance treats as needing
 * prompt attention.
 *
 * Reported by the user in response to explicit questions, never inferred from
 * anything. Every field defaults to false, and false means "not reported",
 * which is not the same as "absent" — the product has no way to establish the
 * second and never claims it.
 */
export interface RedFlagReport {
  suddenVisionChange: boolean;
  significantPain: boolean;
  flashesOrNewFloaters: boolean;
  markedRedness: boolean;
  doubleVision: boolean;
  oneSidedSymptoms: boolean;
}

export function noRedFlags(): RedFlagReport {
  return {
    suddenVisionChange: false,
    significantPain: false,
    flashesOrNewFloaters: false,
    markedRedness: false,
    doubleVision: false,
    oneSidedSymptoms: false,
  };
}

export function hasAnyRedFlag(report: RedFlagReport): boolean {
  return Object.values(report).some(Boolean);
}

export interface SymptomGuidanceThresholds {
  /** Rating at or above which a check-in counts as elevated. */
  elevatedAtOrAbove: number;
  /** Elevated check-ins needed before recurrence is established. */
  recurringCheckInCount: number;
  /** The span those check-ins must cover, so one bad afternoon is not a pattern. */
  recurringWindowDays: number;
  /** Completed recoveries reported worse before that alone is enough. */
  repeatedWorseCount: number;
  /** Blur rating at or above which blur counts as persistent. */
  blurAtOrAbove: number;
  /** Check-ins at that blur level needed to call it persistent. */
  persistentBlurCheckInCount: number;
}

export const defaultSymptomGuidanceThresholds: SymptomGuidanceThresholds = {
  elevatedAtOrAbove: 6,
  recurringCheckInCount: 3,
  // A week, so the suggestion follows a pattern rather than a bad day. Short
  // enough that someone genuinely struggling is not left for a month.
  recurringWindowDays: 7,
  repeatedWorseCount: 3,
  blurAtOrAbove: 6,
  persistentBlurCheckInCount: 3,
};

/* -------------------------------------------------------------------- rules */

/**
 * The routine branch: has a pattern continued despite the product's help?
 *
 * Returns `none` freely. Suggesting an eye examination every week to everyone
 * would make the suggestion worthless to the people who need it, so the bar is
 * a real recurrence over real time.
 */
export function assessSymptomGuidance(
  history: SymptomHistoryInput,
  thresholds: SymptomGuidanceThresholds = defaultSymptomGuidanceThresholds,
): SymptomGuidance {
  const reasons: SymptomGuidanceReason[] = [];
  const windowMs = thresholds.recurringWindowDays * 24 * 60 * 60 * 1000;
  const inWindow = history.recentCheckIns.filter(
    (checkIn) => history.nowMs - checkIn.recordedAtMs <= windowMs,
  );

  const elevated = inWindow.filter(
    (checkIn) => checkIn.overallDiscomfort >= thresholds.elevatedAtOrAbove,
  );
  if (elevated.length >= thresholds.recurringCheckInCount) {
    reasons.push('recurring-elevated-symptoms');
  }

  const blurred = inWindow.filter((checkIn) => checkIn.temporaryBlur >= thresholds.blurAtOrAbove);
  if (blurred.length >= thresholds.persistentBlurCheckInCount) {
    reasons.push('persistent-blur');
  }

  if (history.reportedWorseCount >= thresholds.repeatedWorseCount) {
    reasons.push('repeated-worse-after-recovery');
  }

  if (reasons.length === 0) {
    return { level: 'none', message: null, reasons };
  }
  return {
    level: 'routine-examination-suggested',
    message: ROUTINE_EXAMINATION_MESSAGE,
    reasons,
  };
}

/**
 * The prompt branch, kept as its own function so it can never be diluted by the
 * routine scoring above.
 *
 * A single reported red flag is enough. There is no weighing, no combination
 * rule, and no threshold to cross — the whole point is that this path does not
 * negotiate.
 */
export function assessRedFlags(report: RedFlagReport): SymptomGuidance {
  if (!hasAnyRedFlag(report)) {
    return { level: 'none', message: null, reasons: [] };
  }
  return {
    level: 'prompt-evaluation-suggested',
    message: PROMPT_EVALUATION_MESSAGE,
    reasons: ['red-flag-reported'],
  };
}

/**
 * The combined verdict. The prompt branch always wins, and its reasons are not
 * merged with the routine ones: a user being told to seek prompt attention does
 * not also need to hear that their blink habits have been drifting.
 */
export function combineGuidance(
  routine: SymptomGuidance,
  urgent: SymptomGuidance,
): SymptomGuidance {
  return urgent.level === 'prompt-evaluation-suggested' ? urgent : routine;
}
