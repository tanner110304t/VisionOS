/**
 * What happened to a suggestion, kept on three axes that must never be merged.
 *
 * ## Why three axes and not one status
 *
 * The obvious design is a single status running from `offered` to `completed`
 * to `reported-better`. It is wrong, and wrong in a way that quietly
 * manufactures evidence: it forces a product to answer "did this help?" with a
 * value drawn from "did the user click the button?".
 *
 * These are different questions with different evidence:
 *
 * 1. **Lifecycle** — what the user did with the prompt. Observed directly.
 * 2. **Behavioural recovery** — whether the measured behaviour moved back
 *    toward the user's own baseline afterwards. Observed by the detector, and
 *    only when the detector had a usable signal.
 * 3. **Reported relief** — whether the user says they feel better. Only ever
 *    known if they were asked and answered.
 *
 * A dismissal is not a failure of the intervention: nothing was tried, so
 * nothing failed. Completion is not relief: the user did the thing, which is
 * not the same as the thing working. Behavioural recovery is not relief either:
 * blinking more completely for ninety seconds is a behaviour, not a symptom.
 *
 * Each axis therefore has its own explicit unknown, and unknown is the default.
 * A flattened vocabulary is available via `describeOutcome` for history and
 * export, but it is derived — never stored as the source of truth.
 *
 * Pure and dependency-free.
 */

/** What the user did with the prompt. */
export type InterventionLifecycle =
  | 'offered'
  | 'viewed'
  | 'accepted'
  | 'dismissed'
  | 'completed'
  | 'expired'
  /** The intervention could not be carried out — the flow errored or the session ended mid-way. */
  | 'failed';

/** Whether measured behaviour moved back toward this user's baseline. */
export type BehaviouralRecovery = 'observed' | 'not-observed' | 'unknown';

/** What the user said about how they feel. Never inferred. */
export type ReportedRelief = 'better' | 'same' | 'worse' | 'unknown';

export interface InterventionOutcome {
  lifecycle: InterventionLifecycle;
  behavioural: BehaviouralRecovery;
  reported: ReportedRelief;
}

export function initialOutcome(): InterventionOutcome {
  return { lifecycle: 'offered', behavioural: 'unknown', reported: 'unknown' };
}

/**
 * Lifecycle transitions that are allowed to happen.
 *
 * Terminal states have no successors, so a late event — a click arriving after
 * a suggestion expired, a second response to the same prompt — cannot rewrite
 * history. The engine calls `advanceLifecycle`, which refuses rather than
 * throwing, because a refused transition is an ordinary race and not a bug.
 */
const ALLOWED_TRANSITIONS: Readonly<
  Record<InterventionLifecycle, readonly InterventionLifecycle[]>
> = {
  offered: ['viewed', 'accepted', 'dismissed', 'expired', 'failed'],
  viewed: ['accepted', 'dismissed', 'expired', 'failed'],
  accepted: ['completed', 'dismissed', 'failed', 'expired'],
  completed: [],
  dismissed: [],
  expired: [],
  failed: [],
};

export function canAdvanceLifecycle(
  from: InterventionLifecycle,
  to: InterventionLifecycle,
): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/** Returns the advanced outcome, or the original when the move is not allowed. */
export function advanceLifecycle(
  outcome: InterventionOutcome,
  to: InterventionLifecycle,
): InterventionOutcome {
  if (!canAdvanceLifecycle(outcome.lifecycle, to)) {
    return outcome;
  }
  return { ...outcome, lifecycle: to };
}

/**
 * Records what the detector saw afterwards.
 *
 * Only meaningful for an intervention the user actually carried out. Recording
 * "recovery observed" against a dismissed prompt would attribute an unrelated
 * improvement to something that never happened, which is the single easiest way
 * for this product to fool itself about its own effectiveness.
 */
export function recordBehaviouralRecovery(
  outcome: InterventionOutcome,
  recovery: BehaviouralRecovery,
): InterventionOutcome {
  if (outcome.lifecycle !== 'completed') {
    return outcome;
  }
  return { ...outcome, behavioural: recovery };
}

/**
 * Records what the user said. Accepted after a dismissal as well as a
 * completion: someone who dismissed a prompt and then said they feel worse has
 * told us something real, and discarding it would bias every later comparison
 * toward the interventions people happen to accept.
 */
export function recordReportedRelief(
  outcome: InterventionOutcome,
  reported: ReportedRelief,
): InterventionOutcome {
  if (outcome.lifecycle === 'offered' || outcome.lifecycle === 'viewed') {
    return outcome;
  }
  return { ...outcome, reported };
}

/**
 * The flattened vocabulary, for history rows and research export.
 *
 * Derived on demand and never persisted, so the three axes stay the record and
 * this stays a presentation of it. Reported relief outranks behavioural
 * recovery because it is the outcome the product is actually trying to move;
 * behaviour outranks lifecycle for the same reason.
 */
export type OutcomeDescription =
  | 'reported-better'
  | 'reported-same'
  | 'reported-worse'
  | 'behavioural-recovery-observed'
  | 'completed-no-recovery-observed'
  | 'completed-outcome-unknown'
  | 'accepted-not-completed'
  | 'dismissed'
  | 'expired'
  | 'failed'
  | 'awaiting-response';

export function describeOutcome(outcome: InterventionOutcome): OutcomeDescription {
  if (outcome.reported === 'better') return 'reported-better';
  if (outcome.reported === 'same') return 'reported-same';
  if (outcome.reported === 'worse') return 'reported-worse';

  switch (outcome.lifecycle) {
    case 'completed':
      if (outcome.behavioural === 'observed') return 'behavioural-recovery-observed';
      if (outcome.behavioural === 'not-observed') return 'completed-no-recovery-observed';
      return 'completed-outcome-unknown';
    case 'accepted':
      return 'accepted-not-completed';
    case 'dismissed':
      return 'dismissed';
    case 'expired':
      return 'expired';
    case 'failed':
      return 'failed';
    case 'offered':
    case 'viewed':
      return 'awaiting-response';
  }
}

/**
 * Whether this outcome is evidence *for* the intervention having helped.
 *
 * Nothing consumes this yet — no selector adapts to it, and the product does
 * not learn from outcomes. It exists so that when something does, the standard
 * of evidence is already fixed rather than being chosen by whatever is
 * convenient at the time.
 *
 * Deliberately strict: only a user saying they
 * feel better, or the detector seeing behaviour return toward baseline after a
 * completion, counts. Acceptance and completion on their own count for nothing,
 * because a compliant user is not a helped user.
 */
export function isPositiveEvidence(outcome: InterventionOutcome): boolean {
  return outcome.reported === 'better' || outcome.behavioural === 'observed';
}

/** Whether this outcome is evidence against. Kept separate from "not positive". */
export function isNegativeEvidence(outcome: InterventionOutcome): boolean {
  return (
    outcome.reported === 'worse' ||
    (outcome.lifecycle === 'completed' && outcome.behavioural === 'not-observed')
  );
}

/**
 * True when the outcome carries no information either way. Most outcomes are
 * this, and a product that forgets it will overstate everything it knows.
 */
export function isUninformative(outcome: InterventionOutcome): boolean {
  return !isPositiveEvidence(outcome) && !isNegativeEvidence(outcome);
}
