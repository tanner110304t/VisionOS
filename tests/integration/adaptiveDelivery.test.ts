import { beforeEach, describe, expect, it } from 'vitest';
import { defaultUserSettings } from '@core/domain/settings';
import { isWithinQuietHours } from '@core/interventions/adaptiveInterventionPolicy';
import { createHarness, type Harness } from '../support/harness';
import { expectOk } from '../support/harness';

/**
 * The adaptive engine driving *real* delivery through `MonitoringService`.
 *
 * This suite exists because of a specific failure: the adaptive policy was
 * written, unit-tested, and documented as the product's timing engine while
 * `main.ts` still constructed the legacy near-work policy. Every test passed and
 * none of them ran the code the application actually used.
 *
 * So these tests deliberately do not call the policy. They drive the service
 * exactly as the main process does — start a session, tick a second at a time —
 * and assert on the interventions the service produced. A regression that
 * disconnects the policy again fails here even if every unit test still passes.
 *
 * `policy: 'adaptive'` matches what `main.ts` constructs.
 */

let harness: Harness;

/** Long enough for continuous near work to reach the recommend threshold. */
const ENOUGH_WORK_SECONDS = 46 * 60;

async function startSession(): Promise<void> {
  expectOk(await harness.service.updateSettings({ monitoringEnabled: true }));
  expectOk(await harness.service.start());
}

function delivered(): ReturnType<Harness['service']['buildSnapshot']>['recentInterventions'] {
  return harness.service.buildSnapshot().recentInterventions;
}

beforeEach(async () => {
  harness = createHarness({ policy: 'adaptive' });
  expectOk(await harness.service.initialize());
});

describe('the adaptive policy is the one that runs', () => {
  it('delivers a suggestion whose reason is composed by the recovery assessment', async () => {
    await startSession();
    await harness.work(ENOUGH_WORK_SECONDS);

    const suggestions = delivered();
    expect(suggestions.length).toBeGreaterThan(0);
    // The legacy policy's sentence begins "You have worked for about ...".
    // The adaptive one always leads with why recovery is recommended.
    expect(suggestions[0]?.reason).toContain('Recovery recommended because');
    expect(suggestions[0]?.origin).toBe('automatic');
  });

  it('records the trigger the adaptive engine chose', async () => {
    await startSession();
    await harness.work(ENOUGH_WORK_SECONDS);
    expect(delivered()[0]?.trigger).toBe('continuous-near-work');
  });

  it('says nothing at all before the state warrants it', async () => {
    await startSession();
    await harness.work(10 * 60);
    expect(delivered()).toHaveLength(0);
  });
});

describe('user settings change real delivery', () => {
  /**
   * The clock's local minute of day.
   *
   * Derived rather than assumed: the fixed clock is UTC and the service reads
   * local hours, so a window written as a literal would silence the product on
   * a machine in one timezone and not in another. Every window below is built
   * around this so the tests assert the rule rather than the test runner's
   * offset.
   */
  function localMinuteNow(): number {
    const now = harness.clock.now();
    return now.getHours() * 60 + now.getMinutes();
  }

  const wrap = (minute: number): number => ((minute % 1440) + 1440) % 1440;

  it('delivers nothing inside quiet hours', async () => {
    await startSession();
    expectOk(
      await harness.service.updateSettings({
        quietHoursEnabled: true,
        quietHoursStartMinute: wrap(localMinuteNow() - 60),
        quietHoursEndMinute: wrap(localMinuteNow() + 180),
      }),
    );
    await harness.work(ENOUGH_WORK_SECONDS);

    expect(delivered()).toHaveLength(0);
  });

  it('delivers again once quiet hours no longer cover the current time', async () => {
    await startSession();
    expectOk(
      await harness.service.updateSettings({
        quietHoursEnabled: true,
        quietHoursStartMinute: wrap(localMinuteNow() + 120),
        quietHoursEndMinute: wrap(localMinuteNow() + 240),
      }),
    );
    await harness.work(ENOUGH_WORK_SECONDS);

    expect(delivered().length).toBeGreaterThan(0);
  });

  it('honours a quiet-hours window that crosses midnight', async () => {
    // Deliberately constructed so start > end, and the current minute falls in
    // the wrapped portion. A naive `start <= now && now < end` comparison lets
    // a suggestion through here.
    await startSession();
    const start = wrap(localMinuteNow() - 60);
    const end = wrap(localMinuteNow() + 60);
    expectOk(
      await harness.service.updateSettings({
        quietHoursEnabled: true,
        quietHoursStartMinute: start,
        quietHoursEndMinute: end,
      }),
    );
    // Only meaningful when the window really does wrap; otherwise this repeats
    // the ordinary case above and proves nothing about midnight.
    if (start < end) {
      return;
    }
    await harness.work(ENOUGH_WORK_SECONDS);

    expect(delivered()).toHaveLength(0);
  });

  it('wraps correctly for a window explicitly spanning midnight', () => {
    // The pure rule, asserted directly so midnight coverage does not depend on
    // the machine's timezone placing the fixed clock conveniently.
    const settings = {
      quietHoursEnabled: true,
      quietHoursStartMinute: 21 * 60,
      quietHoursEndMinute: 8 * 60,
    };
    expect(isWithinQuietHours({ ...defaultUserSettings, ...settings }, 23 * 60)).toBe(true);
    expect(isWithinQuietHours({ ...defaultUserSettings, ...settings }, 3 * 60)).toBe(true);
    expect(isWithinQuietHours({ ...defaultUserSettings, ...settings }, 12 * 60)).toBe(false);
  });

  it('stops at the hourly ceiling however long the user keeps working', async () => {
    await startSession();
    expectOk(
      await harness.service.updateSettings({
        maximumInterventionsPerHour: 1,
        interventionIntensity: 'frequent',
      }),
    );

    // Three hours of continuous work with a short cooldown. Without the ceiling
    // this would produce a stream of prompts.
    await harness.work(3 * 60 * 60);

    expect(delivered().length).toBeLessThanOrEqual(1);
  });

  it('delivers nothing at all while monitoring is off', async () => {
    await startSession();
    await harness.work(5 * 60);
    expectOk(await harness.service.updateSettings({ monitoringEnabled: false }));
    await harness.work(ENOUGH_WORK_SECONDS);

    expect(delivered()).toHaveLength(0);
  });
});

describe('dismissals make the product quieter, and recover', () => {
  async function dismissEverythingPending(): Promise<void> {
    const pending = harness.service.buildSnapshot().pendingIntervention;
    if (pending !== null) {
      expectOk(
        await harness.service.respondToIntervention({
          interventionId: pending.id,
          response: 'dismissed',
          postInterventionRating: null,
        }),
      );
    }
  }

  it('lengthens the wait after consecutive dismissals', async () => {
    await startSession();
    expectOk(await harness.service.updateSettings({ maximumInterventionsPerHour: 12 }));

    await harness.work(ENOUGH_WORK_SECONDS);
    await dismissEverythingPending();
    const afterFirst = delivered().length;

    // A stretch that would comfortably clear the base cooldown, but not the
    // backed-off one.
    await harness.work(15 * 60);
    await dismissEverythingPending();
    const afterBackoff = delivered().length;

    expect(afterFirst).toBeGreaterThan(0);
    // The backoff must actually reduce the rate rather than merely existing.
    expect(afterBackoff - afterFirst).toBeLessThanOrEqual(1);
  });

  it('does not let a dismissal streak silence the product for ever', async () => {
    await startSession();
    expectOk(await harness.service.updateSettings({ maximumInterventionsPerHour: 12 }));

    for (let round = 0; round < 6; round += 1) {
      await harness.work(60 * 60);
      await dismissEverythingPending();
    }

    // Bounded backoff means suggestions keep arriving, just less often.
    expect(delivered().length).toBeGreaterThan(1);
  });
});

describe('experimental signals cannot reach a delivery decision', () => {
  it('does not deliver on a collapsed completeness share alone', async () => {
    await startSession();

    // A settled baseline reporting an extreme completeness collapse, with no
    // other cause. The classifier has no ground-truth validation, so it must
    // never be the thing that interrupts someone.
    for (let second = 0; second < 120; second += 1) {
      expectOk(
        await harness.service.reportBlinkObservation({
          blinkDelta: 1,
          validObservationMs: 1000,
          elapsedMs: 1000,
          cameraState: 'tracking',
          calibration: 'sufficient',
          completeBlinkShare: 0.01,
        }),
      );
      await harness.work(1);
    }

    expect(delivered()).toHaveLength(0);
  });

  it('stands camera rules down entirely while the baseline is unsettled', async () => {
    await startSession();

    // A long gap without a blink would normally contribute. Reported against a
    // baseline that is still being rebuilt, it is not evidence of anything.
    for (let second = 0; second < 300; second += 1) {
      expectOk(
        await harness.service.reportBlinkObservation({
          blinkDelta: 0,
          validObservationMs: 1000,
          elapsedMs: 1000,
          cameraState: 'tracking',
          calibration: 'recalibrating',
          completeBlinkShare: null,
        }),
      );
      await harness.work(1);
    }

    expect(delivered()).toHaveLength(0);
  });
});

describe('the rescue path is not the interruption path', () => {
  it('delivers a recovery the user asked for', async () => {
    await startSession();
    expectOk(await harness.service.requestRescue());

    const pending = harness.service.buildSnapshot().pendingIntervention;
    expect(pending?.origin).toBe('user-requested');
    expect(pending?.trigger).toBe('user-requested');
    expect(pending?.type).toBe('distance-viewing-reset');
  });

  it('is not blocked by quiet hours, the hourly ceiling, or the cooldown', async () => {
    await startSession();
    expectOk(
      await harness.service.updateSettings({
        quietHoursEnabled: true,
        quietHoursStartMinute: 0,
        quietHoursEndMinute: 23 * 60 + 59,
        maximumInterventionsPerHour: 1,
      }),
    );
    // Everything that would suppress an automatic suggestion is in force.
    await harness.work(ENOUGH_WORK_SECONDS);
    expect(delivered()).toHaveLength(0);

    expectOk(await harness.service.requestRescue());
    expect(harness.service.buildSnapshot().pendingIntervention?.origin).toBe('user-requested');
  });

  it('does not spend the user’s hourly interruption budget', async () => {
    await startSession();
    expectOk(await harness.service.updateSettings({ maximumInterventionsPerHour: 1 }));

    expectOk(await harness.service.requestRescue());
    const rescue = harness.service.buildSnapshot().pendingIntervention;
    expectOk(
      await harness.service.respondToIntervention({
        interventionId: rescue?.id ?? '',
        response: 'completed',
        postInterventionRating: null,
      }),
    );

    // The automatic path must still have its one suggestion available.
    await harness.work(ENOUGH_WORK_SECONDS);
    expect(delivered().some((item) => item.origin === 'automatic')).toBe(true);
  });

  it('does not stack a second prompt while one is on screen', async () => {
    await startSession();
    expectOk(await harness.service.requestRescue());
    expectOk(await harness.service.requestRescue());

    expect(delivered().filter((item) => item.origin === 'user-requested')).toHaveLength(1);
  });

  it('refuses when there is no session to attach it to', async () => {
    const result = await harness.service.requestRescue();
    expect(result.ok).toBe(false);
  });

  it('a dismissed rescue does not make automatic suggestions quieter', async () => {
    await startSession();
    expectOk(await harness.service.updateSettings({ maximumInterventionsPerHour: 12 }));

    for (let round = 0; round < 4; round += 1) {
      expectOk(await harness.service.requestRescue());
      const pending = harness.service.buildSnapshot().pendingIntervention;
      expectOk(
        await harness.service.respondToIntervention({
          interventionId: pending?.id ?? '',
          response: 'dismissed',
          postInterventionRating: null,
        }),
      );
    }

    // Four dismissals, none of them evidence about the product's timing.
    await harness.work(ENOUGH_WORK_SECONDS);
    expect(delivered().some((item) => item.origin === 'automatic')).toBe(true);
  });
});

describe('outcome axes stay separate through the service', () => {
  it('records relief and disruption independently of completion', async () => {
    await startSession();
    expectOk(await harness.service.requestRescue());
    const pending = harness.service.buildSnapshot().pendingIntervention;

    expectOk(
      await harness.service.respondToIntervention({
        interventionId: pending?.id ?? '',
        response: 'completed',
        postInterventionRating: null,
        perceivedRelief: 'same',
        wasDisruptive: true,
      }),
    );

    const record = delivered().find((item) => item.id === pending?.id);
    expect(record?.response).toBe('completed');
    expect(record?.perceivedRelief).toBe('same');
    expect(record?.wasDisruptive).toBe(true);
  });

  it('leaves unanswered axes null rather than defaulting them', async () => {
    await startSession();
    expectOk(await harness.service.requestRescue());
    const pending = harness.service.buildSnapshot().pendingIntervention;

    expectOk(
      await harness.service.respondToIntervention({
        interventionId: pending?.id ?? '',
        response: 'completed',
        postInterventionRating: null,
      }),
    );

    const record = delivered().find((item) => item.id === pending?.id);
    // Not asked is not the same as "no change", and defaulting would bias every
    // later comparison toward the intervention having done nothing.
    expect(record?.perceivedRelief).toBeNull();
    expect(record?.wasDisruptive).toBeNull();
  });

  it('does not treat completion as evidence of relief', async () => {
    await startSession();
    expectOk(await harness.service.requestRescue());
    const pending = harness.service.buildSnapshot().pendingIntervention;

    expectOk(
      await harness.service.respondToIntervention({
        interventionId: pending?.id ?? '',
        response: 'completed',
        postInterventionRating: null,
      }),
    );

    expect(delivered().find((item) => item.id === pending?.id)?.perceivedRelief).toBeNull();
  });
});

describe('session lifecycle does not duplicate or wedge delivery', () => {
  it('carries the hourly ceiling across a session restart', async () => {
    // The ceiling is a promise about how often a person is interrupted. A
    // restart is not a different person.
    await startSession();
    expectOk(await harness.service.updateSettings({ maximumInterventionsPerHour: 1 }));
    await harness.work(ENOUGH_WORK_SECONDS);
    const afterFirst = delivered().length;

    expectOk(await harness.service.end());
    expectOk(await harness.service.start());
    await harness.work(ENOUGH_WORK_SECONDS);

    expect(delivered().length).toBe(afterFirst);
  });

  it('delivers nothing at all while a session is paused', async () => {
    await startSession();
    expectOk(await harness.service.pause());
    await harness.work(ENOUGH_WORK_SECONDS);

    expect(delivered()).toHaveLength(0);
  });

  it('produces one suggestion per occasion, not one per tick', async () => {
    await startSession();
    await harness.work(ENOUGH_WORK_SECONDS);

    // Nothing was answered, so the pending prompt must suppress every
    // subsequent tick rather than a new record accumulating each second.
    const afterFirst = delivered().length;
    await harness.work(10 * 60);
    expect(delivered().length).toBe(afterFirst);
  });
});

describe('completing a rescue quiets the automatic path, briefly', () => {
  async function completePendingRescue(): Promise<void> {
    expectOk(await harness.service.requestRescue());
    const rescue = harness.service.buildSnapshot().pendingIntervention;
    expectOk(
      await harness.service.respondToIntervention({
        interventionId: rescue?.id ?? '',
        response: 'completed',
        postInterventionRating: null,
      }),
    );
  }

  it('does not fire an automatic suggestion immediately after a completed rescue', async () => {
    // The hole this closes: before it, a user could finish a break they asked
    // for and be told to take a break on the very next tick.
    await startSession();
    await harness.work(ENOUGH_WORK_SECONDS);
    // Nothing automatic yet — the near-work counter is what will drive it.
    const before = delivered().filter((item) => item.origin === 'automatic').length;

    await completePendingRescue();
    await harness.work(60);

    expect(delivered().filter((item) => item.origin === 'automatic')).toHaveLength(before);
  });

  it('resumes automatic suggestions once the quiet period has passed', async () => {
    await startSession();
    await completePendingRescue();

    // Completing a recovery resets the near-work counter, so the work below is
    // what rebuilds the case for a suggestion as well as clearing the quiet
    // period.
    await harness.work(ENOUGH_WORK_SECONDS);

    expect(delivered().some((item) => item.origin === 'automatic')).toBe(true);
  });

  it('never blocks another manual rescue', async () => {
    await startSession();
    await completePendingRescue();

    // Immediately afterwards, inside the quiet period.
    expectOk(await harness.service.requestRescue());
    expect(harness.service.buildSnapshot().pendingIntervention?.origin).toBe('user-requested');
  });

  it('still does not count the rescue against the hourly ceiling', async () => {
    await startSession();
    expectOk(await harness.service.updateSettings({ maximumInterventionsPerHour: 1 }));
    await completePendingRescue();

    // One automatic suggestion must still be available after the quiet period.
    await harness.work(ENOUGH_WORK_SECONDS);
    expect(delivered().some((item) => item.origin === 'automatic')).toBe(true);
  });

  it('does not apply after a dismissed rescue, because no break was taken', async () => {
    await startSession();
    await harness.work(ENOUGH_WORK_SECONDS - 60);

    expectOk(await harness.service.requestRescue());
    const rescue = harness.service.buildSnapshot().pendingIntervention;
    expectOk(
      await harness.service.respondToIntervention({
        interventionId: rescue?.id ?? '',
        response: 'dismissed',
        postInterventionRating: null,
      }),
    );
    await harness.work(120);

    expect(delivered().some((item) => item.origin === 'automatic')).toBe(true);
  });
});

describe('deleting all data clears what the user taught the process', () => {
  /**
   * The button says "delete everything permanently". These assert that it is
   * true of state that never reached the disk, which is the part that was
   * quietly wrong: the rolling blink window, the experimental completeness
   * share, the record of recent interruptions, the dismissal streak, and the
   * last completed recovery all lived in memory and went on steering delivery.
   *
   * None of it is any less the user's for having been in-memory only.
   */

  /** Builds up every piece of in-memory personal state the service holds. */
  async function accumulatePersonalState(): Promise<void> {
    await startSession();
    for (let second = 0; second < 30; second += 1) {
      expectOk(
        await harness.service.reportBlinkObservation({
          blinkDelta: 1,
          validObservationMs: 1000,
          elapsedMs: 1000,
          cameraState: 'tracking',
          calibration: 'sufficient',
          completeBlinkShare: 0.42,
        }),
      );
      await harness.work(1);
    }

    // An automatic suggestion, dismissed, so a streak and an interruption exist.
    await harness.work(ENOUGH_WORK_SECONDS);
    const pending = harness.service.buildSnapshot().pendingIntervention;
    if (pending !== null) {
      expectOk(
        await harness.service.respondToIntervention({
          interventionId: pending.id,
          response: 'dismissed',
          postInterventionRating: null,
        }),
      );
    }

    // And a completed rescue, so a recovery-completion time exists.
    expectOk(await harness.service.requestRescue());
    const rescue = harness.service.buildSnapshot().pendingIntervention;
    expectOk(
      await harness.service.respondToIntervention({
        interventionId: rescue?.id ?? '',
        response: 'completed',
        postInterventionRating: null,
      }),
    );
  }

  it('clears the rolling blink window', async () => {
    await accumulatePersonalState();
    expect(harness.service.buildSnapshot().blinkMetrics.sessionBlinkCount).toBeGreaterThan(0);

    expectOk(await harness.service.deleteAllData());

    const after = harness.service.buildSnapshot().blinkMetrics;
    expect(after.sessionBlinkCount).toBe(0);
    expect(after.validObservationSeconds).toBe(0);
    expect(after.secondsSinceLastBlink).toBeNull();
  });

  it('forgets the camera state and the experimental completeness share', async () => {
    await accumulatePersonalState();
    expectOk(await harness.service.deleteAllData());
    expect(harness.service.buildSnapshot().cameraState).toBe('disabled');
  });

  it('stops holding the recovery quiet period against the user', async () => {
    await accumulatePersonalState();
    expectOk(await harness.service.deleteAllData());

    // A completed recovery moments ago would have suppressed this. After
    // deletion there is no such record, so a fresh session behaves as new.
    expectOk(await harness.service.start());
    await harness.work(ENOUGH_WORK_SECONDS);

    expect(
      harness.service.buildSnapshot().recentInterventions.some((i) => i.origin === 'automatic'),
    ).toBe(true);
  });

  it('forgets the dismissal streak, so the product is not quieter afterwards', async () => {
    await accumulatePersonalState();
    // Several more dismissals, enough to reach the backoff ceiling.
    for (let round = 0; round < 4; round += 1) {
      await harness.work(60 * 60);
      const pending = harness.service.buildSnapshot().pendingIntervention;
      if (pending !== null) {
        expectOk(
          await harness.service.respondToIntervention({
            interventionId: pending.id,
            response: 'dismissed',
            postInterventionRating: null,
          }),
        );
      }
    }

    expectOk(await harness.service.deleteAllData());
    expectOk(await harness.service.start());
    await harness.work(ENOUGH_WORK_SECONDS);

    // With the streak cleared the base cooldown applies again, so the first
    // suggestion after deletion arrives on the ordinary schedule.
    expect(
      harness.service.buildSnapshot().recentInterventions.some((i) => i.origin === 'automatic'),
    ).toBe(true);
  });

  it('forgets recent interruptions, so the hourly ceiling starts clean', async () => {
    await startSession();
    expectOk(await harness.service.updateSettings({ maximumInterventionsPerHour: 1 }));
    await harness.work(ENOUGH_WORK_SECONDS);
    expect(delivered().filter((i) => i.origin === 'automatic').length).toBe(1);

    expectOk(await harness.service.deleteAllData());
    // Settings returned to defaults, so re-apply the ceiling being tested.
    expectOk(await harness.service.updateSettings({ maximumInterventionsPerHour: 1 }));
    expectOk(await harness.service.start());
    await harness.work(ENOUGH_WORK_SECONDS);

    // The hour has not elapsed. Without clearing the record this would have
    // been suppressed as already-at-ceiling.
    expect(delivered().some((i) => i.origin === 'automatic')).toBe(true);
  });

  it('leaves nothing of the user behind in the snapshot', async () => {
    await accumulatePersonalState();
    expectOk(await harness.service.deleteAllData());

    const after = harness.service.buildSnapshot();
    expect(after.session).toBeNull();
    expect(after.pendingIntervention).toBeNull();
    expect(after.recentInterventions).toEqual([]);
    expect(after.recentCheckIns).toEqual([]);
    expect(after.lastSessionSummary).toBeNull();
    expect(after.blinkMetrics.sessionBlinkCount).toBe(0);
  });
});
