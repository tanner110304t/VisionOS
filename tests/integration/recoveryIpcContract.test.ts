import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, expectOk, type Harness } from '../support/harness';

/**
 * The contract on every endpoint this change added or widened.
 *
 * Three endpoints are in scope: `recovery:rescue-request` (new),
 * `intervention:respond` (gained two outcome fields), and
 * `camera:blink-observation` (gained two summary states).
 *
 * The renderer is sandboxed and context-isolated, but it is also the process
 * that runs a WASM model and holds a camera stream, so it is exactly the
 * component least worth trusting. Every assertion below is written from the
 * position that the renderer is hostile: it may send anything, in any shape, at
 * any time, and the main process must refuse it without side effects.
 */

let harness: Harness;

beforeEach(async () => {
  harness = createHarness({ policy: 'adaptive' });
  expectOk(await harness.service.initialize());
  expectOk(await harness.service.start());
});

/** The one thing every rejection must have in common: nothing changed. */
function stateFingerprint(): string {
  const snapshot = harness.service.buildSnapshot();
  return JSON.stringify({
    interventions: snapshot.recentInterventions,
    checkIns: snapshot.recentCheckIns,
    settings: snapshot.settings,
    session: snapshot.session,
    pending: snapshot.pendingIntervention,
  });
}

describe('intervention:respond accepts only enumerated values', () => {
  async function pendingRescueId(): Promise<string> {
    expectOk(await harness.service.requestRescue());
    return harness.service.buildSnapshot().pendingIntervention?.id ?? '';
  }

  it('rejects a response outside the enumeration', async () => {
    const id = await pendingRescueId();
    const before = stateFingerprint();

    const result = await harness.service.respondToIntervention({
      interventionId: id,
      response: 'obliterated',
      postInterventionRating: null,
    });

    expect(result.ok).toBe(false);
    expect(stateFingerprint()).toBe(before);
  });

  it('rejects a perceived relief outside the enumeration', async () => {
    const id = await pendingRescueId();
    const before = stateFingerprint();

    const result = await harness.service.respondToIntervention({
      interventionId: id,
      response: 'completed',
      postInterventionRating: null,
      perceivedRelief: 'cured',
    });

    expect(result.ok).toBe(false);
    expect(stateFingerprint()).toBe(before);
  });

  it('rejects a non-boolean disruption answer', async () => {
    const id = await pendingRescueId();
    const result = await harness.service.respondToIntervention({
      interventionId: id,
      response: 'completed',
      postInterventionRating: null,
      wasDisruptive: 'sort of',
    });
    expect(result.ok).toBe(false);
  });

  it('rejects a rating outside the permitted range', async () => {
    const id = await pendingRescueId();
    expect(
      (
        await harness.service.respondToIntervention({
          interventionId: id,
          response: 'completed',
          postInterventionRating: 99,
        })
      ).ok,
    ).toBe(false);
  });

  it('rejects a payload that is not an object at all', async () => {
    for (const payload of [null, undefined, 'completed', 42, []]) {
      expect((await harness.service.respondToIntervention(payload)).ok).toBe(false);
    }
  });

  it('rejects a missing intervention id rather than guessing which one', async () => {
    await pendingRescueId();
    const result = await harness.service.respondToIntervention({
      response: 'completed',
      postInterventionRating: null,
    });
    expect(result.ok).toBe(false);
  });

  it('rejects an id that does not exist', async () => {
    await pendingRescueId();
    const before = stateFingerprint();

    const result = await harness.service.respondToIntervention({
      interventionId: 'not-a-real-id',
      response: 'completed',
      postInterventionRating: null,
    });

    expect(result.ok).toBe(false);
    expect(stateFingerprint()).toBe(before);
  });

  it('refuses to answer the same suggestion twice', async () => {
    const id = await pendingRescueId();
    expectOk(
      await harness.service.respondToIntervention({
        interventionId: id,
        response: 'completed',
        postInterventionRating: null,
        perceivedRelief: 'better',
      }),
    );

    const second = await harness.service.respondToIntervention({
      interventionId: id,
      response: 'dismissed',
      postInterventionRating: null,
      perceivedRelief: 'worse',
    });

    expect(second.ok).toBe(false);
    // The original answer stands; a late message cannot rewrite it.
    const record = harness.service
      .buildSnapshot()
      .recentInterventions.find((item) => item.id === id);
    expect(record?.response).toBe('completed');
    expect(record?.perceivedRelief).toBe('better');
  });

  it('does not let an unknown field reach stored state', async () => {
    const id = await pendingRescueId();
    expectOk(
      await harness.service.respondToIntervention({
        interventionId: id,
        response: 'completed',
        postInterventionRating: null,
        // A renderer inventing fields must not be able to write them.
        notificationStatus: 'delivered',
        origin: 'automatic',
        sessionId: 'someone-elses-session',
      }),
    );

    const record = harness.service
      .buildSnapshot()
      .recentInterventions.find((item) => item.id === id);
    expect(record?.notificationStatus).toBe('not-attempted');
    expect(record?.origin).toBe('user-requested');
    expect(record?.sessionId).toBe(harness.service.buildSnapshot().session?.id);
  });
});

describe('camera:blink-observation accepts only enumerated states and bounded numbers', () => {
  const valid = {
    blinkDelta: 1,
    validObservationMs: 1000,
    elapsedMs: 1000,
    cameraState: 'tracking' as const,
    calibration: 'sufficient' as const,
    completeBlinkShare: 0.5,
  };

  it('rejects a calibration status outside the enumeration', async () => {
    const result = await harness.service.reportBlinkObservation({
      ...valid,
      calibration: 'perfectly-calibrated',
    });
    expect(result.ok).toBe(false);
  });

  it('rejects a completeness share outside zero to one', async () => {
    for (const share of [-0.1, 1.5, Number.NaN]) {
      expect(
        (await harness.service.reportBlinkObservation({ ...valid, completeBlinkShare: share })).ok,
      ).toBe(false);
    }
  });

  it('accepts a withheld completeness share as null', async () => {
    expectOk(await harness.service.reportBlinkObservation({ ...valid, completeBlinkShare: null }));
  });

  it('rejects a missing calibration status rather than assuming one', async () => {
    const { calibration: _omitted, ...withoutCalibration } = valid;
    expect((await harness.service.reportBlinkObservation(withoutCalibration)).ok).toBe(false);
  });

  it('still rejects an implausible blink delta', async () => {
    expect(
      (await harness.service.reportBlinkObservation({ ...valid, blinkDelta: 999_999 })).ok,
    ).toBe(false);
  });

  it('changes no session or settings state when refused', async () => {
    const before = stateFingerprint();
    await harness.service.reportBlinkObservation({ ...valid, calibration: 'nonsense' });
    expect(stateFingerprint()).toBe(before);
  });
});

describe('recovery:rescue-request carries no caller-controlled data', () => {
  it('produces an identical record every time, so nothing caller-side varies it', async () => {
    // The signature is the first control — `requestRescue()` accepts no payload,
    // so a hostile renderer has nothing to supply. This asserts the consequence
    // rather than the signature: two rescues in two sessions differ only in the
    // identifiers the main process generates.
    expectOk(await harness.service.requestRescue());
    const first = harness.service.buildSnapshot().pendingIntervention;
    expectOk(await harness.service.end());
    expectOk(await harness.service.start());
    expectOk(await harness.service.requestRescue());
    const second = harness.service.buildSnapshot().pendingIntervention;

    const withoutIdentity = (intervention: NonNullable<typeof first>): Record<string, unknown> => {
      const { id: _id, sessionId: _sessionId, deliveredAt: _deliveredAt, ...rest } = intervention;
      return rest;
    };

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    if (first === null || second === null) return;
    expect(withoutIdentity(second)).toEqual(withoutIdentity(first));
  });

  it('produces fixed copy that no caller can influence', async () => {
    expectOk(await harness.service.requestRescue());
    const pending = harness.service.buildSnapshot().pendingIntervention;

    expect(pending?.reason).toBe('You asked for a recovery break.');
    expect(pending?.type).toBe('distance-viewing-reset');
    expect(pending?.trigger).toBe('user-requested');
    expect(pending?.origin).toBe('user-requested');
  });

  it('sends no notification at all, so no copy reaches the shell', async () => {
    expectOk(await harness.service.requestRescue());

    expect(harness.notifications.sent).toHaveLength(0);
    expect(harness.service.buildSnapshot().pendingIntervention?.notificationStatus).toBe(
      'not-attempted',
    );
  });

  it('takes its duration from configuration, not from the caller', async () => {
    expectOk(await harness.service.requestRescue());
    expect(harness.service.buildSnapshot().pendingIntervention?.suggestedDurationSeconds).toBe(
      harness.service.buildSnapshot().thresholds.distanceViewingResetSeconds,
    );
  });

  it('attaches to the running session and cannot name another', async () => {
    expectOk(await harness.service.requestRescue());
    const snapshot = harness.service.buildSnapshot();
    expect(snapshot.pendingIntervention?.sessionId).toBe(snapshot.session?.id);
  });

  it('mutates nothing except the intervention list and the pending prompt', async () => {
    const before = harness.service.buildSnapshot();
    expectOk(await harness.service.requestRescue());
    const after = harness.service.buildSnapshot();

    expect(after.settings).toEqual(before.settings);
    expect(after.recentCheckIns).toEqual(before.recentCheckIns);
    // Session counters are untouched: asking for a break is not taking one.
    expect(after.session?.activeDurationSeconds).toBe(before.session?.activeDurationSeconds);
    expect(after.session?.meaningfulBreakCount).toBe(before.session?.meaningfulBreakCount);
    expect(after.blinkMetrics.sessionBlinkCount).toBe(before.blinkMetrics.sessionBlinkCount);
    expect(after.recentInterventions).toHaveLength(before.recentInterventions.length + 1);
  });

  it('refuses without a session rather than creating one', async () => {
    expectOk(await harness.service.end());
    const before = stateFingerprint();

    const result = await harness.service.requestRescue();

    expect(result.ok).toBe(false);
    expect(stateFingerprint()).toBe(before);
  });
});
