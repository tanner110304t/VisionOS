import { describe, expect, it } from 'vitest';
import {
  MINIMUM_PROMPTS_FOR_YIELD,
  summariseInsights,
  type InsightsInput,
} from '@core/insights/insightsSummary';
import { makeCheckIn, makeIntervention, makeSession } from '../support/fixtures';

/**
 * The aggregation behind the Insights screen.
 *
 * These assert the two properties the screen depends on to stay honest: that
 * the two intervention origins are never pooled, and that the headline measure
 * is withheld — rather than shown as zero — whenever it cannot be stated.
 *
 * Every date here is built from a local `Date` and read back through the same
 * local bucketing the code uses, so the suite does not silently depend on the
 * machine running in UTC.
 */

const NOW = new Date(2026, 5, 15, 14, 0, 0);

/** An ISO instant `daysAgo` before `NOW`, at a fixed local hour. */
function daysAgo(days: number, hour = 10): string {
  const date = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - days, hour, 0, 0);
  return date.toISOString();
}

function summarise(overrides: Partial<InsightsInput> = {}) {
  return summariseInsights({
    sessions: [],
    interventions: [],
    checkIns: [],
    now: NOW,
    ...overrides,
  });
}

/** `count` automatic suggestions, the first `helpful` of them rated better. */
function automatic(count: number, helpful: number) {
  return Array.from({ length: count }, (_unused, index) =>
    makeIntervention({
      id: `auto-${String(index)}`,
      origin: 'automatic',
      deliveredAt: daysAgo(1),
      respondedAt: daysAgo(1, 11),
      response: 'completed',
      perceivedRelief: index < helpful ? 'better' : 'same',
    }),
  );
}

describe('the reporting window', () => {
  it('covers fourteen days, oldest first, including days with nothing in them', () => {
    const summary = summarise();
    expect(summary.windowDays).toBe(14);
    expect(summary.days).toHaveLength(14);
    expect(summary.days.every((day) => day.workingMinutes === 0)).toBe(true);
    expect(summary.hasAnyRecords).toBe(false);
  });

  it('buckets a session onto the local day it started, not the day it ended', () => {
    const summary = summarise({
      sessions: [
        makeSession({
          id: 'a',
          // Late evening local, running past local midnight.
          startedAt: new Date(
            NOW.getFullYear(),
            NOW.getMonth(),
            NOW.getDate() - 1,
            23,
            30,
          ).toISOString(),
          endedAt: new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), 1, 0).toISOString(),
          activeDurationSeconds: 3600,
        }),
      ],
    });

    // Second to last entry is yesterday; the work belongs to the day the user
    // was working, not the day the clock rolled over.
    expect(summary.days.at(-2)?.workingMinutes).toBe(60);
    expect(summary.days.at(-1)?.workingMinutes).toBe(0);
  });

  it('excludes anything older than the window', () => {
    const summary = summarise({
      sessions: [makeSession({ id: 'old', startedAt: daysAgo(40), activeDurationSeconds: 6000 })],
    });
    expect(summary.totalWorkingMinutes).toBe(0);
    expect(summary.hasAnyRecords).toBe(false);
  });

  it('skips a record whose timestamp cannot be parsed rather than bucketing it somewhere', () => {
    const summary = summarise({
      checkIns: [makeCheckIn({ id: 'broken', recordedAt: 'not a date' })],
    });
    expect(summary.checkInCount).toBe(0);
    expect(summary.hasAnyRecords).toBe(false);
  });
});

describe('the two origins are never pooled', () => {
  it('counts an automatic suggestion and a requested rescue separately', () => {
    const summary = summarise({
      interventions: [
        makeIntervention({ id: 'a', origin: 'automatic', deliveredAt: daysAgo(1) }),
        makeIntervention({ id: 'b', origin: 'user-requested', deliveredAt: daysAgo(1) }),
        makeIntervention({ id: 'c', origin: 'user-requested', deliveredAt: daysAgo(2) }),
      ],
    });

    expect(summary.automatic.delivered).toBe(1);
    expect(summary.rescue.delivered).toBe(2);
  });

  it('never lets a rescue contribute to the helpful recovery yield', () => {
    // Enough rescues to clear the minimum on their own, every one of them
    // helpful. The yield must still be withheld: none of them says anything
    // about whether the product's own timing works.
    const rescues = Array.from({ length: 20 }, (_unused, index) =>
      makeIntervention({
        id: `rescue-${String(index)}`,
        origin: 'user-requested',
        deliveredAt: daysAgo(1),
        response: 'completed',
        perceivedRelief: 'better',
      }),
    );

    const summary = summarise({ interventions: rescues });
    expect(summary.helpfulRecoveryYield).toBeNull();
    expect(summary.yieldUnavailableReason).toBe('insufficient-prompts');
    expect(summary.rescue.helpful).toBe(20);
  });

  it('counts only automatic deliveries in a day bucket', () => {
    const summary = summarise({
      interventions: [
        makeIntervention({ id: 'a', origin: 'automatic', deliveredAt: daysAgo(0) }),
        makeIntervention({ id: 'b', origin: 'user-requested', deliveredAt: daysAgo(0) }),
      ],
    });
    expect(summary.days.at(-1)?.automaticDelivered).toBe(1);
  });
});

describe('the helpful recovery yield is withheld rather than guessed', () => {
  it('is null below the minimum number of suggestions', () => {
    const summary = summarise({
      interventions: automatic(MINIMUM_PROMPTS_FOR_YIELD - 1, 5),
    });
    expect(summary.helpfulRecoveryYield).toBeNull();
    expect(summary.yieldUnavailableReason).toBe('insufficient-prompts');
  });

  it('is null when enough were offered but none was rated', () => {
    // The case that matters most: a zero numerator here would read as "nothing
    // helped" when what it means is that nobody answered.
    const unrated = Array.from({ length: MINIMUM_PROMPTS_FOR_YIELD }, (_unused, index) =>
      makeIntervention({
        id: `auto-${String(index)}`,
        origin: 'automatic',
        deliveredAt: daysAgo(1),
        response: 'completed',
        perceivedRelief: null,
      }),
    );

    const summary = summarise({ interventions: unrated });
    expect(summary.helpfulRecoveryYield).toBeNull();
    expect(summary.yieldUnavailableReason).toBe('no-answers');
    expect(summary.automatic.completed).toBe(MINIMUM_PROMPTS_FOR_YIELD);
    expect(summary.automatic.rated).toBe(0);
  });

  it('divides by everything offered, not by everything completed', () => {
    // Twenty offered, ten completed, five of those helpful. The yield is 5/20,
    // not 5/10: a suggestion nobody acted on is a suggestion that did not help.
    const interventions = [
      ...automatic(10, 5),
      ...Array.from({ length: 10 }, (_unused, index) =>
        makeIntervention({
          id: `ignored-${String(index)}`,
          origin: 'automatic',
          deliveredAt: daysAgo(1),
          response: 'dismissed',
        }),
      ),
    ];

    const summary = summarise({ interventions });
    expect(summary.helpfulRecoveryYield).toBeCloseTo(0.25, 5);
    expect(summary.automatic.delivered).toBe(20);
    expect(summary.automatic.dismissed).toBe(10);
  });

  it('reports the rated count alongside, so the figure can be read in context', () => {
    const summary = summarise({ interventions: automatic(12, 3) });
    expect(summary.automatic.rated).toBe(12);
    expect(summary.automatic.helpful).toBe(3);
  });
});

describe('the disruption axis is counted separately from relief', () => {
  it('tallies a completed, helpful, badly timed suggestion on both axes at once', () => {
    const summary = summarise({
      interventions: [
        makeIntervention({
          id: 'a',
          origin: 'automatic',
          deliveredAt: daysAgo(1),
          response: 'completed',
          perceivedRelief: 'better',
          wasDisruptive: true,
        }),
      ],
    });

    expect(summary.automatic.helpful).toBe(1);
    expect(summary.automatic.badlyTimed).toBe(1);
    expect(summary.automatic.timingRated).toBe(1);
  });

  it('does not count an unanswered timing question as good timing', () => {
    const summary = summarise({
      interventions: [
        makeIntervention({
          id: 'a',
          origin: 'automatic',
          deliveredAt: daysAgo(1),
          response: 'completed',
          wasDisruptive: null,
        }),
      ],
    });
    expect(summary.automatic.timingRated).toBe(0);
    expect(summary.automatic.badlyTimed).toBe(0);
  });
});

describe('self-reported figures', () => {
  it('averages overall discomfort and reports null when there is nothing to average', () => {
    expect(summarise().averageOverallDiscomfort).toBeNull();

    const summary = summarise({
      checkIns: [
        makeCheckIn({ id: 'a', recordedAt: daysAgo(1), overallDiscomfort: 2 }),
        makeCheckIn({ id: 'b', recordedAt: daysAgo(2), overallDiscomfort: 5 }),
      ],
    });
    expect(summary.averageOverallDiscomfort).toBe(3.5);
    expect(summary.checkInCount).toBe(2);
  });
});
