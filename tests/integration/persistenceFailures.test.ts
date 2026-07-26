import { describe, expect, it } from 'vitest';
import { makeSession, makeSettings } from '../support/fixtures';
import { createHarness, expectErr, expectOk } from '../support/harness';

const CHECK_IN = {
  overallDiscomfort: 5,
  dryness: 5,
  temporaryBlur: 5,
  focusingDifficulty: 5,
  headache: 5,
  optionalNotes: null,
};

/**
 * Every mutating operation must persist before it commits. These inject a
 * deterministic write failure at each one and assert the documented outcome:
 * a typed error, memory unchanged, and nothing on disk claiming otherwise.
 */
describe('a failed write leaves no trace of the operation', () => {
  it('start: no session in memory or on disk', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    const savesBefore = harness.repository.saveCount;

    harness.repository.failNextSaves(1, 'disk full');
    const result = await harness.service.start();

    expect(expectErr(result)).toContain('disk full');
    expect(harness.service.hasActiveSession()).toBe(false);
    expect(harness.service.buildSnapshot().session).toBeNull();
    expect(harness.repository.peek().sessions).toHaveLength(0);
    expect(harness.repository.saveCount).toBe(savesBefore);
  });

  it('pause: the session stays active', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());

    harness.repository.failNextSaves(1, 'disk full');
    const result = await harness.service.pause();

    expect(expectErr(result)).toContain('disk full');
    expect(harness.service.isMonitoringActive()).toBe(true);
    expect(harness.repository.peek().sessions[0]?.status).toBe('active');
  });

  it('resume: the session stays paused', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());
    expectOk(await harness.service.pause());

    harness.repository.failNextSaves(1, 'disk full');
    const result = await harness.service.resume();

    expect(expectErr(result)).toContain('disk full');
    expect(harness.service.isMonitoringActive()).toBe(false);
    expect(harness.repository.peek().sessions[0]?.status).toBe('paused');
  });

  it('end: the session keeps running', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());
    await harness.work(3);

    harness.repository.failNextSaves(1, 'disk full');
    const result = await harness.service.end();

    expect(expectErr(result)).toContain('disk full');
    expect(harness.service.hasActiveSession()).toBe(true);
    expect(harness.service.buildSnapshot().lastSessionSummary).toBeNull();
    expect(harness.repository.peek().sessions[0]?.endedAt).toBeNull();
  });

  it('settings update: the old value is still shown and stored', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());

    harness.repository.failNextSaves(1, 'disk full');
    const result = await harness.service.updateSettings({ interventionMode: 'assist' });

    expect(expectErr(result)).toContain('disk full');
    expect(harness.service.getSettings().interventionMode).toBe('passive');
    expect(harness.service.buildSnapshot().settings.interventionMode).toBe('passive');
    expect(harness.repository.peek().settings.interventionMode).toBe('passive');
  });

  it('retention change: the preference does not appear applied', async () => {
    const harness = createHarness({
      initialState: {
        settings: makeSettings(),
        sessions: [makeSession()],
        interventions: [],
        checkIns: [],
      },
    });
    expectOk(await harness.service.initialize());

    harness.repository.failNextSaves(1, 'disk full');
    const result = await harness.service.updateSettings({
      dataRetentionPreference: 'session-only',
    });

    expect(expectErr(result)).toContain('disk full');
    expect(harness.service.getSettings().dataRetentionPreference).toBe('keep-until-deleted');
    // The records the new preference would have removed are still there.
    expect(harness.repository.peek().sessions).toHaveLength(1);
  });

  it('monitoring disabled: the session is not closed', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());

    harness.repository.failNextSaves(1, 'disk full');
    const result = await harness.service.updateSettings({ monitoringEnabled: false });

    expect(expectErr(result)).toContain('disk full');
    expect(harness.service.getSettings().monitoringEnabled).toBe(true);
    expect(harness.service.hasActiveSession()).toBe(true);
  });

  it('check-in: nothing is recorded', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());

    harness.repository.failNextSaves(1, 'disk full');
    const result = await harness.service.submitCheckIn(CHECK_IN);

    expect(expectErr(result)).toContain('disk full');
    expect(harness.service.buildSnapshot().recentCheckIns).toHaveLength(0);
    expect(harness.repository.peek().checkIns).toHaveLength(0);
  });

  it('intervention response: the suggestion stays unanswered', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());
    await harness.work(61);

    const interventionId = harness.service.buildSnapshot().pendingIntervention?.id ?? '';
    expect(interventionId).not.toBe('');

    harness.repository.failNextSaves(1, 'disk full');
    const result = await harness.service.respondToIntervention({
      interventionId,
      response: 'completed',
      postInterventionRating: 4,
    });

    expect(expectErr(result)).toContain('disk full');
    const snapshot = harness.service.buildSnapshot();
    expect(snapshot.pendingIntervention?.id).toBe(interventionId);
    expect(snapshot.recentInterventions[0]?.response).toBe('pending');
    // The break credit that completion would have granted was not applied.
    expect(snapshot.session?.meaningfulBreakCount).toBe(0);
    expect(harness.repository.peek().interventions[0]?.response).toBe('pending');
  });

  it('completing onboarding: the user is not marked as onboarded', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());

    harness.repository.failNextSaves(1, 'disk full');
    const result = await harness.service.completeOnboarding();

    expect(expectErr(result)).toContain('disk full');
    expect(harness.service.getSettings().onboardingCompletedAt).toBeNull();
  });

  it('delete all: nothing is reported as deleted', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.submitCheckIn(CHECK_IN));

    harness.repository.failNextSaves(1, 'permission denied');
    const result = await harness.service.deleteAllData();

    expect(expectErr(result)).toContain('permission denied');
    expect(harness.repository.peek().checkIns).toHaveLength(1);
    expect(harness.service.buildSnapshot().recentCheckIns).toHaveLength(1);
  });

  it('shutdown: the failure is reported rather than swallowed', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());
    await harness.work(3);

    harness.repository.failNextSaves(1, 'disk full');
    const result = await harness.service.shutdown();

    expect(expectErr(result)).toContain('disk full');
  });
});

describe('a failed checkpoint during a tick', () => {
  it('does not deliver the suggestion it could not save', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());
    await harness.work(59);

    // The tick that crosses the elevated threshold is the one that fails.
    harness.repository.failNextSaves(1, 'disk full');
    harness.clock.advanceSeconds(1);
    await harness.service.tick();
    harness.clock.advanceSeconds(1);
    await harness.service.tick();

    const snapshot = harness.service.buildSnapshot();
    // Exactly one suggestion exists: the retry, not the failed attempt.
    expect(snapshot.recentInterventions).toHaveLength(1);
    expect(harness.repository.peek().interventions).toHaveLength(1);
  });

  it('surfaces the failure to the user instead of only logging it', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());

    // The checkpoint falls due exactly on the tenth second, and that write fails.
    harness.repository.failNextSaves(1, 'disk full');
    await harness.work(10);

    expect(harness.service.buildSnapshot().storageWarning).toContain('disk full');
  });

  it('keeps the session running and the timer live despite the failure', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());

    harness.repository.failNextSaves(1, 'disk full');
    await harness.work(10);

    const snapshot = harness.service.buildSnapshot();
    expect(snapshot.session?.status).toBe('active');
    expect(snapshot.session?.activeDurationSeconds).toBe(10);
  });

  it('leaves the last successful checkpoint as the recovery point', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());
    await harness.work(10);

    const checkpointed = harness.repository.peek().sessions[0]?.checkpointedAt;

    // Every write fails for the whole stretch, so the checkpoint cannot move.
    harness.repository.failNextSaves(100, 'disk full');
    await harness.work(15);

    expect(harness.repository.peek().sessions[0]?.checkpointedAt).toBe(checkpointed);
    // The counters that could not be written are the ones a crash would lose.
    expect(harness.repository.peek().sessions[0]?.activeDurationSeconds).toBe(10);
  });

  it('retries on the next tick, so a transient failure heals itself', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());

    harness.repository.failNextSaves(1, 'disk full');
    await harness.work(10);
    expect(harness.service.buildSnapshot().storageWarning).not.toBeNull();

    await harness.work(1);

    expect(harness.service.buildSnapshot().storageWarning).toBeNull();
    expect(harness.repository.peek().sessions[0]?.activeDurationSeconds).toBe(11);
  });
});
