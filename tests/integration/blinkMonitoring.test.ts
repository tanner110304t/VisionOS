import { beforeEach, describe, expect, it } from 'vitest';
import type { CameraState } from '@shared/contracts/ipc';
import { appSnapshotSchema } from '@shared/validation/ipc.schemas';
import { parseWith } from '@shared/validation/parse';
import { createHarness, expectErr, expectOk, type Harness } from '../support/harness';

/**
 * Reports `seconds` of observation with `blinks` spread evenly across it.
 *
 * Even spacing matters: bunching every blink at the start would leave a long
 * trailing gap and trip the time-since-last-blink rule instead of the rate
 * rule, which is not what these tests are describing.
 */
async function observe(
  harness: Harness,
  seconds: number,
  options: { blinks?: number; cameraState?: CameraState; validRatio?: number } = {},
): Promise<void> {
  const { blinks = 0, cameraState = 'tracking', validRatio = 1 } = options;
  const spacing = blinks > 0 ? seconds / blinks : Number.POSITIVE_INFINITY;

  for (let index = 0; index < seconds; index += 1) {
    harness.clock.advanceSeconds(1);
    await harness.service.tick();
    const blinkDelta =
      blinks > 0 && Math.floor(index % spacing) === 0 && index / spacing < blinks ? 1 : 0;
    expectOk(
      await harness.service.reportBlinkObservation({
        blinkDelta,
        validObservationMs: Math.round(1000 * validRatio),
        elapsedMs: 1000,
        cameraState,
        // A settled baseline by default: these tests are about aggregates and
        // rules, and an unsettled one would stand the camera rules down and
        // make them pass for the wrong reason.
        calibration: 'sufficient',
        completeBlinkShare: null,
      }),
    );
  }
}

let harness: Harness;

beforeEach(async () => {
  harness = createHarness();
  expectOk(await harness.service.initialize());
});

describe('the camera contract carries nothing but numbers', () => {
  it('rejects a payload that is not a valid observation', async () => {
    const result = await harness.service.reportBlinkObservation({ blinkDelta: 'lots' });
    expect(result.ok).toBe(false);
  });

  it('rejects an implausible blink delta rather than trusting the renderer', async () => {
    const result = await harness.service.reportBlinkObservation({
      blinkDelta: 999_999,
      validObservationMs: 1000,
      elapsedMs: 1000,
      cameraState: 'tracking',
      calibration: 'sufficient',
      completeBlinkShare: null,
    });
    expect(result.ok).toBe(false);
  });

  it('rejects an unknown camera state', async () => {
    expect((await harness.service.reportCameraState('definitely-not-a-state')).ok).toBe(false);
  });

  it('accepts a well-formed observation', async () => {
    expectOk(
      await harness.service.reportBlinkObservation({
        blinkDelta: 2,
        validObservationMs: 1000,
        elapsedMs: 1000,
        cameraState: 'tracking',
        calibration: 'sufficient',
        completeBlinkShare: null,
      }),
    );
  });

  it('produces a snapshot that still satisfies the IPC contract', async () => {
    expectOk(await harness.service.start());
    await observe(harness, 30, { blinks: 10 });
    const parsed = parseWith(appSnapshotSchema, harness.service.buildSnapshot());
    expect(parsed.ok ? null : parsed.error).toBeNull();
  });
});

describe('blink aggregates reach the session record', () => {
  it('accumulates blinks and valid observation onto the running session', async () => {
    expectOk(await harness.service.start());
    await observe(harness, 20, { blinks: 6 });

    const snapshot = harness.service.buildSnapshot();
    expect(snapshot.blinkMetrics.sessionBlinkCount).toBe(6);
    expect(snapshot.blinkMetrics.validObservationSeconds).toBe(20);
  });

  it('persists the aggregates with the session, not per-sample values', async () => {
    expectOk(await harness.service.start());
    await observe(harness, 20, { blinks: 6 });
    expectOk(await harness.service.end());

    const stored = harness.repository.peek().sessions[0];
    expect(stored?.blinkCount).toBe(6);
    expect(stored?.validObservationSeconds).toBe(20);
    // The stored session has no field capable of holding a sample or an image.
    expect(Object.keys(stored ?? {})).not.toContain('landmarks');
    expect(Object.keys(stored ?? {})).not.toContain('frames');
  });

  it('ignores observations while the session is paused', async () => {
    expectOk(await harness.service.start());
    await observe(harness, 5, { blinks: 5 });
    expectOk(await harness.service.pause());

    await observe(harness, 10, { blinks: 10 });

    expect(harness.service.buildSnapshot().blinkMetrics.sessionBlinkCount).toBe(5);
  });

  it('starts a new session with a clean blink window', async () => {
    expectOk(await harness.service.start());
    await observe(harness, 20, { blinks: 8 });
    expectOk(await harness.service.end());

    expectOk(await harness.service.start());
    expect(harness.service.buildSnapshot().blinkMetrics.sessionBlinkCount).toBe(0);
  });
});

describe('the rate is withheld until it means something', () => {
  it('reports no rate before enough valid observation', async () => {
    expectOk(await harness.service.start());
    await observe(harness, 10, { blinks: 3 });

    const metrics = harness.service.buildSnapshot().blinkMetrics;
    expect(metrics.blinksPerMinute).toBeNull();
    expect(metrics.rateUnavailableReason).toBe('insufficient-observation');
  });

  it('reports a rate once enough valid observation exists', async () => {
    expectOk(await harness.service.start());
    await observe(harness, 30, { blinks: 15 });

    expect(harness.service.buildSnapshot().blinkMetrics.blinksPerMinute).not.toBeNull();
  });

  it('reports no rate while the face is not visible', async () => {
    expectOk(await harness.service.start());
    await observe(harness, 30, { blinks: 15 });
    await observe(harness, 1, { cameraState: 'no-face', validRatio: 0 });

    const metrics = harness.service.buildSnapshot().blinkMetrics;
    expect(metrics.blinksPerMinute).toBeNull();
    expect(metrics.rateUnavailableReason).toBe('no-signal');
  });
});

describe('the blink rule', () => {
  // The near-work rule has priority and would otherwise fire first on elapsed
  // time alone, masking whatever the blink rule does. Pushing it out of reach
  // isolates the rule under test.
  beforeEach(async () => {
    harness = createHarness({ thresholds: { nearWorkElevatedAfterSeconds: 100_000 } });
    expectOk(await harness.service.initialize());
  });

  it('does not fire on a low rate until enough has been observed', async () => {
    expectOk(await harness.service.start());
    // Low blinking, but only 30 s of observation â€” below the rule's minimum.
    await observe(harness, 30, { blinks: 2 });

    expect(harness.service.buildSnapshot().pendingIntervention).toBeNull();
  });

  it('fires a blink reset on a sustained low rate, and says why', async () => {
    expectOk(await harness.service.start());
    await observe(harness, 150, { blinks: 10 });

    const pending = harness.service.buildSnapshot().pendingIntervention;
    expect(pending?.type).toBe('voluntary-blink-reset');
    expect(pending?.trigger).toBe('low-blink-activity');
    expect(pending?.reason).toContain('blinks per minute');
  });

  it('never fires from an absent camera, because absence is not low blinking', async () => {
    expectOk(await harness.service.start());
    await observe(harness, 200, { blinks: 0, cameraState: 'no-face', validRatio: 0 });

    const pending = harness.service.buildSnapshot().pendingIntervention;
    // The near-work rule may still fire on time alone; the blink rule must not.
    expect(pending?.trigger).not.toBe('low-blink-activity');
  });

  it('does not fire on a healthy blink rate', async () => {
    expectOk(await harness.service.start());
    await observe(harness, 150, { blinks: 60 });

    const pending = harness.service.buildSnapshot().pendingIntervention;
    expect(pending?.trigger).not.toBe('low-blink-activity');
  });
});

describe('notification lifecycle', () => {
  beforeEach(async () => {
    harness = createHarness({ thresholds: { nearWorkElevatedAfterSeconds: 100_000 } });
    expectOk(await harness.service.initialize());
  });

  it('records delivery separately from the user answering', async () => {
    expectOk(await harness.service.updateSettings({ interventionMode: 'assist' }));
    expectOk(await harness.service.start());
    await observe(harness, 150, { blinks: 10 });

    const pending = harness.service.buildSnapshot().pendingIntervention;
    expect(pending?.notificationStatus).toBe('delivered');
    // Delivered is not completed: the outcome is still open.
    expect(pending?.response).toBe('pending');
    expect(harness.notifications.sent).toHaveLength(1);
    expect(harness.notifications.sent[0]?.interventionId).toBe(pending?.id);
  });

  it('keeps the suggestion when the platform cannot show notifications', async () => {
    harness.notifications.nextDelivery = 'unsupported';
    expectOk(await harness.service.updateSettings({ interventionMode: 'assist' }));
    expectOk(await harness.service.start());
    await observe(harness, 150, { blinks: 10 });

    const pending = harness.service.buildSnapshot().pendingIntervention;
    expect(pending).not.toBeNull();
    expect(pending?.notificationStatus).toBe('unsupported');
  });

  it('keeps the suggestion when delivery fails', async () => {
    harness.notifications.nextDelivery = 'failed';
    expectOk(await harness.service.updateSettings({ interventionMode: 'assist' }));
    expectOk(await harness.service.start());
    await observe(harness, 150, { blinks: 10 });

    const pending = harness.service.buildSnapshot().pendingIntervention;
    expect(pending).not.toBeNull();
    expect(pending?.notificationStatus).toBe('failed');
  });

  it('attempts no notification in passive mode', async () => {
    expectOk(await harness.service.start());
    await observe(harness, 150, { blinks: 10 });

    expect(harness.notifications.sent).toHaveLength(0);
    expect(harness.service.buildSnapshot().pendingIntervention?.notificationStatus).toBe(
      'not-attempted',
    );
  });

  it('reports a test notification failure rather than claiming success', async () => {
    harness.notifications.nextDelivery = 'failed';
    expect(expectErr(await harness.service.sendTestNotification())).toBeTruthy();
  });

  it('relays the reason verbatim rather than inventing its own', async () => {
    // The service cannot know why Windows refused; the adapter can. Rewriting
    // the reason here would replace a specific, actionable message with a
    // generic one, which is how the original silent failure survived so long.
    harness.notifications.nextDelivery = 'failed';
    harness.notifications.nextReason = 'Focus assist is on';
    expect(expectErr(await harness.service.sendTestNotification())).toBe('Focus assist is on');
  });

  it('sends a test notification when asked', async () => {
    expectOk(await harness.service.sendTestNotification());
    expect(harness.notifications.sent).toHaveLength(1);
  });
});

describe('snoozing is distinct from dismissing', () => {
  beforeEach(async () => {
    harness = createHarness({ thresholds: { nearWorkElevatedAfterSeconds: 100_000 } });
    expectOk(await harness.service.initialize());
  });

  async function reachSuggestion(): Promise<string> {
    expectOk(await harness.service.start());
    await observe(harness, 150, { blinks: 10 });
    return harness.service.buildSnapshot().pendingIntervention?.id ?? '';
  }

  it('records a snooze with a time to come back', async () => {
    const id = await reachSuggestion();
    expectOk(
      await harness.service.respondToIntervention({
        interventionId: id,
        response: 'snoozed',
        postInterventionRating: null,
      }),
    );

    const recorded = harness.repository.peek().interventions.find((item) => item.id === id);
    expect(recorded?.response).toBe('snoozed');
    expect(recorded?.snoozedUntil).not.toBeNull();
  });

  it('records a dismissal with no return time', async () => {
    const id = await reachSuggestion();
    expectOk(
      await harness.service.respondToIntervention({
        interventionId: id,
        response: 'dismissed',
        postInterventionRating: null,
      }),
    );

    const recorded = harness.repository.peek().interventions.find((item) => item.id === id);
    expect(recorded?.response).toBe('dismissed');
    expect(recorded?.snoozedUntil).toBeNull();
  });

  it('clears the prompt on snooze', async () => {
    const id = await reachSuggestion();
    expectOk(
      await harness.service.respondToIntervention({
        interventionId: id,
        response: 'snoozed',
        postInterventionRating: null,
      }),
    );
    expect(harness.service.buildSnapshot().pendingIntervention).toBeNull();
  });
});

describe('session-only retention covers blink records too', () => {
  it('writes no session or suggestion records to disk', async () => {
    expectOk(await harness.service.updateSettings({ dataRetentionPreference: 'session-only' }));
    expectOk(await harness.service.start());
    await observe(harness, 150, { blinks: 10 });

    const stored = harness.repository.peek();
    expect(stored.sessions).toHaveLength(0);
    expect(stored.interventions).toHaveLength(0);
    // The live view still works from memory.
    expect(harness.service.buildSnapshot().blinkMetrics.sessionBlinkCount).toBe(10);
  });
});
