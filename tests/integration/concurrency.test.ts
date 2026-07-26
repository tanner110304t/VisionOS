import { describe, expect, it } from 'vitest';
import { createDeferred } from '../support/fixtures';
import { createHarness, expectOk } from '../support/harness';

/**
 * These are the interleavings the audit called out: an interval tick landing in
 * the middle of a user command. Each one holds a write open at a known point
 * with a deferred promise rather than racing a timer.
 */
describe('a tick cannot interleave with a user command', () => {
  it('pause taken during an in-flight tick still stops accumulation', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());
    await harness.work(9);

    // Hold the next write open, then fire a tick and a pause into the queue.
    const gate = createDeferred();
    let released = false;
    harness.repository.onBeforeSave = () => (released ? Promise.resolve() : gate.promise);

    harness.clock.advanceSeconds(1);
    const tick = harness.service.tick();
    const pause = harness.service.pause();

    released = true;
    gate.resolve();

    expectOk(await tick);
    expectOk(await pause);

    harness.repository.onBeforeSave = null;
    const afterPause = harness.service.buildSnapshot();
    expect(afterPause.session?.status).toBe('paused');

    // The session is paused, so further ticks must add nothing at all.
    const activeAtPause = afterPause.session?.activeDurationSeconds ?? 0;
    await harness.work(20);
    expect(harness.service.buildSnapshot().session?.activeDurationSeconds).toBe(activeAtPause);
  });

  it('end taken during an in-flight tick produces exactly one closed session', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());
    await harness.work(11);

    const gate = createDeferred();
    let released = false;
    harness.repository.onBeforeSave = () => (released ? Promise.resolve() : gate.promise);

    harness.clock.advanceSeconds(1);
    const tick = harness.service.tick();
    const end = harness.service.end();

    released = true;
    gate.resolve();
    await tick;
    expectOk(await end);
    harness.repository.onBeforeSave = null;

    const stored = harness.repository.peek();
    expect(stored.sessions).toHaveLength(1);
    expect(stored.sessions[0]?.status).toBe('ended');
    expect(harness.service.hasActiveSession()).toBe(false);
  });

  it('answering a suggestion while a tick is in flight records exactly one response', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());
    await harness.work(61);

    const pending = harness.service.buildSnapshot().pendingIntervention;
    expect(pending).not.toBeNull();
    const interventionId = pending?.id ?? '';

    const gate = createDeferred();
    let released = false;
    harness.repository.onBeforeSave = () => (released ? Promise.resolve() : gate.promise);

    harness.clock.advanceSeconds(1);
    const tick = harness.service.tick();
    const respond = harness.service.respondToIntervention({
      interventionId,
      response: 'completed',
      postInterventionRating: 2,
    });

    released = true;
    gate.resolve();
    await tick;
    expectOk(await respond);
    harness.repository.onBeforeSave = null;

    const stored = harness.repository.peek();
    const answered = stored.interventions.filter((item) => item.id === interventionId);
    expect(answered).toHaveLength(1);
    expect(answered[0]?.response).toBe('completed');
    // The tick must not have delivered a second suggestion in the gap.
    expect(stored.interventions).toHaveLength(1);
  });
});

describe('no lost updates across queued commands', () => {
  it('applies every queued settings change without losing one', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());

    const gate = createDeferred();
    let released = false;
    harness.repository.onBeforeSave = () => (released ? Promise.resolve() : gate.promise);

    const first = harness.service.updateSettings({ notificationsEnabled: false });
    const second = harness.service.updateSettings({ interventionMode: 'assist' });
    const third = harness.service.updateSettings({ interventionIntensity: 'minimal' });

    released = true;
    gate.resolve();
    expectOk(await first);
    expectOk(await second);
    expectOk(await third);
    harness.repository.onBeforeSave = null;

    // A read-modify-write race would have dropped the earlier two changes.
    const stored = harness.repository.peek();
    expect(stored.settings.notificationsEnabled).toBe(false);
    expect(stored.settings.interventionMode).toBe('assist');
    expect(stored.settings.interventionIntensity).toBe('minimal');
  });

  it('keeps every queued check-in', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());

    const base = {
      overallDiscomfort: 1,
      dryness: 1,
      temporaryBlur: 1,
      focusingDifficulty: 1,
      headache: 1,
      optionalNotes: null,
    };

    const submissions = await Promise.all([
      harness.service.submitCheckIn({ ...base, dryness: 1 }),
      harness.service.submitCheckIn({ ...base, dryness: 2 }),
      harness.service.submitCheckIn({ ...base, dryness: 3 }),
    ]);
    submissions.forEach(expectOk);

    const stored = harness.repository.peek();
    expect(stored.checkIns).toHaveLength(3);
    expect(stored.checkIns.map((item) => item.dryness).sort()).toEqual([1, 2, 3]);
  });

  it('runs commands in submission order', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());

    const start = harness.service.start();
    const pause = harness.service.pause();
    const resume = harness.service.resume();
    const end = harness.service.end();

    expectOk(await start);
    expectOk(await pause);
    expectOk(await resume);
    expectOk(await end);

    // Out-of-order execution would have made pause or resume illegal.
    expect(harness.repository.peek().sessions[0]?.status).toBe('ended');
  });
});

describe('a refused command does not block the queue', () => {
  it('continues serving commands after one is refused', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());

    const refused = await harness.service.pause();
    expect(refused.ok).toBe(false);

    expectOk(await harness.service.start());
    expect(harness.service.isMonitoringActive()).toBe(true);
  });

  it('continues after a failed write', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());

    harness.repository.failNextSaves(1, 'disk full');
    const failed = await harness.service.start();
    expect(failed.ok).toBe(false);

    expectOk(await harness.service.start());
    expect(harness.service.isMonitoringActive()).toBe(true);
  });
});

describe('snapshots are never half-committed', () => {
  it('does not expose a session while its first write is still in flight', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());

    const gate = createDeferred();
    let released = false;
    harness.repository.onBeforeSave = () => (released ? Promise.resolve() : gate.promise);

    const starting = harness.service.start();

    // The write has not completed, so nothing about the session may be visible.
    expect(harness.service.buildSnapshot().session).toBeNull();
    expect(harness.service.hasActiveSession()).toBe(false);

    released = true;
    gate.resolve();
    expectOk(await starting);
    harness.repository.onBeforeSave = null;

    expect(harness.service.buildSnapshot().session?.status).toBe('active');
  });
});
