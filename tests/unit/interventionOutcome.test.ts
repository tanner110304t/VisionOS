import { describe, expect, it } from 'vitest';
import {
  advanceLifecycle,
  canAdvanceLifecycle,
  describeOutcome,
  initialOutcome,
  isNegativeEvidence,
  isPositiveEvidence,
  isUninformative,
  recordBehaviouralRecovery,
  recordReportedRelief,
} from '@core/interventions/interventionOutcome';

/**
 * The outcome model, whose entire purpose is refusing to conflate three
 * different questions: what the user did with the prompt, what the detector saw
 * afterwards, and how the user says they feel.
 */

describe('the lifecycle', () => {
  it('starts offered and knows nothing else', () => {
    const outcome = initialOutcome();
    expect(outcome.lifecycle).toBe('offered');
    expect(outcome.behavioural).toBe('unknown');
    expect(outcome.reported).toBe('unknown');
  });

  it('advances through the ordinary path', () => {
    let outcome = initialOutcome();
    outcome = advanceLifecycle(outcome, 'viewed');
    outcome = advanceLifecycle(outcome, 'accepted');
    outcome = advanceLifecycle(outcome, 'completed');
    expect(outcome.lifecycle).toBe('completed');
  });

  it('allows acceptance without a separate view, since a click implies both', () => {
    expect(canAdvanceLifecycle('offered', 'accepted')).toBe(true);
  });

  it('refuses to leave a terminal state', () => {
    // A click arriving after the prompt expired, or a second response to the
    // same suggestion. An ordinary race, not a bug — so it is refused quietly.
    for (const terminal of ['completed', 'dismissed', 'expired', 'failed'] as const) {
      expect(canAdvanceLifecycle(terminal, 'accepted')).toBe(false);
    }
  });

  it('returns the outcome unchanged rather than throwing on a refused move', () => {
    const done = advanceLifecycle(initialOutcome(), 'dismissed');
    expect(advanceLifecycle(done, 'completed')).toEqual(done);
  });

  it('cannot skip backwards', () => {
    expect(canAdvanceLifecycle('completed', 'offered')).toBe(false);
  });
});

describe('behavioural recovery is only recorded where it could mean something', () => {
  it('records recovery after a completion', () => {
    const completed = advanceLifecycle(advanceLifecycle(initialOutcome(), 'accepted'), 'completed');
    expect(recordBehaviouralRecovery(completed, 'observed').behavioural).toBe('observed');
  });

  it('refuses to attribute recovery to a dismissed prompt', () => {
    // Nothing was done, so an improvement afterwards is not this
    // intervention's. This is the single easiest way for the product to fool
    // itself about its own effectiveness.
    const dismissed = advanceLifecycle(initialOutcome(), 'dismissed');
    expect(recordBehaviouralRecovery(dismissed, 'observed').behavioural).toBe('unknown');
  });

  it('records an explicit absence of recovery, which is not the same as unknown', () => {
    const completed = advanceLifecycle(advanceLifecycle(initialOutcome(), 'accepted'), 'completed');
    expect(recordBehaviouralRecovery(completed, 'not-observed').behavioural).toBe('not-observed');
  });
});

describe('reported relief is only ever what the user said', () => {
  it('records a report after a completion', () => {
    const completed = advanceLifecycle(advanceLifecycle(initialOutcome(), 'accepted'), 'completed');
    expect(recordReportedRelief(completed, 'better').reported).toBe('better');
  });

  it('records a report after a dismissal too', () => {
    // Someone who dismissed a prompt and then says they feel worse has told us
    // something real. Discarding it would bias every comparison toward the
    // interventions people happen to accept.
    const dismissed = advanceLifecycle(initialOutcome(), 'dismissed');
    expect(recordReportedRelief(dismissed, 'worse').reported).toBe('worse');
  });

  it('will not accept a report before the user has responded at all', () => {
    expect(recordReportedRelief(initialOutcome(), 'better').reported).toBe('unknown');
  });

  it('never infers relief from behaviour', () => {
    const completed = recordBehaviouralRecovery(
      advanceLifecycle(advanceLifecycle(initialOutcome(), 'accepted'), 'completed'),
      'observed',
    );
    expect(completed.reported).toBe('unknown');
  });
});

describe('the flattened description', () => {
  const completed = advanceLifecycle(advanceLifecycle(initialOutcome(), 'accepted'), 'completed');

  it('puts what the user said above what was measured', () => {
    const both = recordReportedRelief(
      recordBehaviouralRecovery(completed, 'not-observed'),
      'better',
    );
    expect(describeOutcome(both)).toBe('reported-better');
  });

  it('reports measured recovery when nothing was said', () => {
    expect(describeOutcome(recordBehaviouralRecovery(completed, 'observed'))).toBe(
      'behavioural-recovery-observed',
    );
  });

  it('keeps a completion with no outcome distinct from one with a negative outcome', () => {
    expect(describeOutcome(completed)).toBe('completed-outcome-unknown');
    expect(describeOutcome(recordBehaviouralRecovery(completed, 'not-observed'))).toBe(
      'completed-no-recovery-observed',
    );
  });

  it('does not call a dismissal a failure', () => {
    expect(describeOutcome(advanceLifecycle(initialOutcome(), 'dismissed'))).toBe('dismissed');
  });

  it('describes an unanswered prompt as awaiting a response', () => {
    expect(describeOutcome(initialOutcome())).toBe('awaiting-response');
  });
});

describe('what counts as evidence', () => {
  const completed = advanceLifecycle(advanceLifecycle(initialOutcome(), 'accepted'), 'completed');

  it('counts a user saying they feel better', () => {
    expect(isPositiveEvidence(recordReportedRelief(completed, 'better'))).toBe(true);
  });

  it('counts measured recovery', () => {
    expect(isPositiveEvidence(recordBehaviouralRecovery(completed, 'observed'))).toBe(true);
  });

  it('does not count mere compliance', () => {
    // A user who did the thing is not a user who was helped, and a
    // personalisation loop that cannot tell those apart will learn to prefer
    // whichever intervention is easiest to click.
    expect(isPositiveEvidence(completed)).toBe(false);
    expect(isUninformative(completed)).toBe(true);
  });

  it('counts a worse report against the intervention', () => {
    expect(isNegativeEvidence(recordReportedRelief(completed, 'worse'))).toBe(true);
  });

  it('treats most outcomes as carrying no information at all', () => {
    expect(isUninformative(initialOutcome())).toBe(true);
    expect(isUninformative(advanceLifecycle(initialOutcome(), 'dismissed'))).toBe(true);
  });

  it('keeps "not positive" and "negative" apart', () => {
    const dismissed = advanceLifecycle(initialOutcome(), 'dismissed');
    expect(isPositiveEvidence(dismissed)).toBe(false);
    expect(isNegativeEvidence(dismissed)).toBe(false);
  });
});
