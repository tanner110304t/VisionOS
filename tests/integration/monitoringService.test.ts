import { beforeEach, describe, expect, it } from 'vitest';
import type { AppSnapshot } from '@shared/contracts/ipc';
import { appSnapshotSchema } from '@shared/validation/ipc.schemas';
import { parseWith } from '@shared/validation/parse';
import { createHarness, expectOk, type Harness } from '../support/harness';

describe('the first vertical slice, end to end', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = createHarness();
    expectOk(await harness.service.initialize());
  });

  it('walks the whole flow: onboard, start, escalate, suggest, complete, check in, end', async () => {
    const { service } = harness;

    // 1. Onboarding is required before anything else.
    expect(service.buildSnapshot().settings.onboardingCompletedAt).toBeNull();
    expectOk(await service.completeOnboarding());
    expect(service.buildSnapshot().settings.onboardingCompletedAt).not.toBeNull();

    // 2. Starting a session begins observation.
    expectOk(await service.start());
    expect(service.isMonitoringActive()).toBe(true);
    expect(service.buildSnapshot().loads.nearWork.state).toBe('low');

    // 3. Near-work load escalates with uninterrupted work.
    await harness.work(30);
    expect(service.buildSnapshot().loads.nearWork.state).toBe('moderate');
    expect(service.buildSnapshot().pendingIntervention).toBeNull();

    // 4. Past the elevated threshold a suggestion appears.
    await harness.work(31);
    const withSuggestion = service.buildSnapshot();
    expect(withSuggestion.loads.nearWork.state).toBe('elevated');
    expect(withSuggestion.pendingIntervention?.type).toBe('distance-viewing-reset');

    // 5. Completing it is recorded and resets the near-work counter.
    const interventionId = withSuggestion.pendingIntervention?.id ?? '';
    expectOk(
      await service.respondToIntervention({
        interventionId,
        response: 'completed',
        postInterventionRating: 3,
      }),
    );

    const afterResponse = service.buildSnapshot();
    expect(afterResponse.pendingIntervention).toBeNull();
    expect(afterResponse.loads.nearWork.state).toBe('low');
    expect(afterResponse.session?.meaningfulBreakCount).toBe(1);
    expect(afterResponse.recentInterventions[0]?.response).toBe('completed');
    expect(afterResponse.recentInterventions[0]?.postInterventionRating).toBe(3);

    // 6. A symptom check-in is stored locally and shown on the dashboard.
    expectOk(
      await service.submitCheckIn({
        overallDiscomfort: 5,
        dryness: 6,
        temporaryBlur: 1,
        focusingDifficulty: 2,
        headache: 0,
        optionalNotes: 'end of a long block',
      }),
    );
    expect(service.buildSnapshot().recentCheckIns[0]?.dryness).toBe(6);

    // 7. Ending the session leaves a summary that outlives the session itself.
    expectOk(await service.end());
    const finished = service.buildSnapshot();
    expect(finished.session).toBeNull();
    expect(service.isMonitoringActive()).toBe(false);

    const summary = finished.lastSessionSummary;
    expect(summary).not.toBeNull();
    expect(summary?.interventionsDelivered).toBe(1);
    expect(summary?.interventionsCompleted).toBe(1);
    expect(summary?.checkInCount).toBe(1);
    expect(summary?.longestContinuousNearWorkSeconds).toBe(61);

    // The persisted session reflects the same numbers.
    expect(harness.repository.peek().sessions[0]?.status).toBe('ended');
    expect(harness.repository.peek().sessions[0]?.closureReason).toBe('user-ended');
  });

  it('produces a snapshot that satisfies the IPC contract', async () => {
    expectOk(await harness.service.start());
    await harness.work(65);
    const parsed = parseWith(appSnapshotSchema, harness.service.buildSnapshot());
    expect(parsed.ok ? null : parsed.error).toBeNull();
  });
});

describe('session controls', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = createHarness();
    expectOk(await harness.service.initialize());
  });

  it('refuses to start when monitoring is disabled', async () => {
    expectOk(await harness.service.updateSettings({ monitoringEnabled: false }));
    const result = await harness.service.start();
    expect(result).toEqual({ ok: false, error: 'Monitoring is turned off in Settings.' });
  });

  it('refuses to start a second session', async () => {
    expectOk(await harness.service.start());
    const second = await harness.service.start();
    expect(second).toEqual({ ok: false, error: 'A session is already running.' });
  });

  it('observes nothing while paused and resumes correctly', async () => {
    const { service } = harness;
    expectOk(await service.start());
    await harness.work(10);
    expectOk(await service.pause());

    await harness.work(30);
    expect(service.buildSnapshot().session?.activeDurationSeconds).toBe(10);
    expect(service.isMonitoringActive()).toBe(false);

    expectOk(await service.resume());
    await harness.work(5);
    expect(service.buildSnapshot().session?.activeDurationSeconds).toBe(15);
  });

  it('ends a running session when monitoring is switched off', async () => {
    expectOk(await harness.service.start());
    await harness.work(5);
    expectOk(await harness.service.updateSettings({ monitoringEnabled: false }));
    expect(harness.service.hasActiveSession()).toBe(false);
    expect(harness.service.buildSnapshot().lastSessionSummary).not.toBeNull();
  });

  it('stops monitoring on shutdown', async () => {
    expectOk(await harness.service.start());
    await harness.work(5);
    expectOk(await harness.service.shutdown());
    expect(harness.service.isMonitoringActive()).toBe(false);
    expect(harness.service.hasActiveSession()).toBe(false);
  });

  it('credits a real idle break without any suggestion involved', async () => {
    expectOk(await harness.service.start());
    await harness.work(40);
    await harness.idle(12);
    const snapshot = harness.service.buildSnapshot();
    expect(snapshot.session?.meaningfulBreakCount).toBe(1);
    expect(snapshot.loads.nearWork.state).toBe('low');
  });
});

describe('responding to suggestions', () => {
  let harness: Harness;

  async function reachSuggestion(): Promise<AppSnapshot> {
    expectOk(await harness.service.start());
    await harness.work(61);
    return harness.service.buildSnapshot();
  }

  beforeEach(async () => {
    harness = createHarness();
    expectOk(await harness.service.initialize());
  });

  it('dismissing records the outcome and does not credit a break', async () => {
    const snapshot = await reachSuggestion();
    const id = snapshot.pendingIntervention?.id ?? '';

    expectOk(
      await harness.service.respondToIntervention({
        interventionId: id,
        response: 'dismissed',
        postInterventionRating: null,
      }),
    );

    const after = harness.service.buildSnapshot();
    expect(after.pendingIntervention).toBeNull();
    expect(after.session?.meaningfulBreakCount).toBe(0);
    expect(after.loads.nearWork.state).toBe('elevated');
    expect(after.recentInterventions[0]?.response).toBe('dismissed');
    expect(after.recentInterventions[0]?.respondedAt).not.toBeNull();
  });

  it('refuses to answer the same suggestion twice', async () => {
    const snapshot = await reachSuggestion();
    const id = snapshot.pendingIntervention?.id ?? '';
    const input = {
      interventionId: id,
      response: 'completed' as const,
      postInterventionRating: null,
    };

    expectOk(await harness.service.respondToIntervention(input));
    expect(await harness.service.respondToIntervention(input)).toEqual({
      ok: false,
      error: 'That suggestion has already been answered.',
    });
  });

  it('refuses an unknown intervention id', async () => {
    await reachSuggestion();
    expect(
      await harness.service.respondToIntervention({
        interventionId: 'does-not-exist',
        response: 'completed',
        postInterventionRating: null,
      }),
    ).toEqual({ ok: false, error: 'That suggestion is no longer available.' });
  });

  it('rejects a malformed response payload at the boundary', async () => {
    await reachSuggestion();
    const result = await harness.service.respondToIntervention({ interventionId: 42 });
    expect(result.ok).toBe(false);
  });

  it('marks an unanswered suggestion as expired when the session ends', async () => {
    await reachSuggestion();
    expectOk(await harness.service.end());
    expect(harness.service.buildSnapshot().recentInterventions[0]?.response).toBe('expired');
  });

  it('sends no system notification in passive mode', async () => {
    await reachSuggestion();
    expect(harness.notifications.sent).toHaveLength(0);
  });

  it('sends a system notification in assist mode', async () => {
    expectOk(await harness.service.updateSettings({ interventionMode: 'assist' }));
    await reachSuggestion();
    expect(harness.notifications.sent).toHaveLength(1);
    expect(harness.notifications.sent[0]?.title).toContain('far away');
  });

  it('sends no notification in assist mode when notifications are switched off', async () => {
    expectOk(
      await harness.service.updateSettings({
        interventionMode: 'assist',
        notificationsEnabled: false,
      }),
    );
    await reachSuggestion();
    expect(harness.notifications.sent).toHaveLength(0);
  });
});

describe('deleting all local data', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = createHarness();
    expectOk(await harness.service.initialize());
  });

  it('removes every record, ends the session, and resets settings', async () => {
    const { service } = harness;
    expectOk(await service.completeOnboarding());
    expectOk(await service.updateSettings({ interventionMode: 'assist' }));
    expectOk(await service.start());
    await harness.work(61);
    expectOk(
      await service.submitCheckIn({
        overallDiscomfort: 4,
        dryness: 4,
        temporaryBlur: 4,
        focusingDifficulty: 4,
        headache: 4,
        optionalNotes: 'a note',
      }),
    );

    expectOk(await service.deleteAllData());

    const after = service.buildSnapshot();
    expect(after.session).toBeNull();
    expect(after.recentCheckIns).toHaveLength(0);
    expect(after.recentInterventions).toHaveLength(0);
    expect(after.lastSessionSummary).toBeNull();
    expect(after.pendingIntervention).toBeNull();
    expect(after.settings.interventionMode).toBe('passive');
    // Onboarding is part of what was deleted, so the user starts genuinely fresh.
    expect(after.settings.onboardingCompletedAt).toBeNull();

    const stored = harness.repository.peek();
    expect(stored.sessions).toHaveLength(0);
    expect(stored.checkIns).toHaveLength(0);
    expect(stored.interventions).toHaveLength(0);
  });

  it('discards everything on shutdown when retention is session-only', async () => {
    const { service } = harness;
    expectOk(await service.updateSettings({ dataRetentionPreference: 'session-only' }));
    expectOk(await service.start());
    await harness.work(5);
    expectOk(await service.shutdown());

    expect(harness.repository.peek().sessions).toHaveLength(0);
  });

  it('keeps records on shutdown when retention is keep-until-deleted', async () => {
    const { service } = harness;
    expectOk(await service.start());
    await harness.work(5);
    expectOk(await service.shutdown());

    expect(harness.repository.peek().sessions).toHaveLength(1);
  });
});

describe('retention takes effect immediately, not at shutdown', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = createHarness();
    expectOk(await harness.service.initialize());
  });

  it('clears stored records the moment session-only is chosen', async () => {
    const { service } = harness;
    expectOk(await service.start());
    await harness.work(20);
    expectOk(await service.end());
    expect(harness.repository.peek().sessions).toHaveLength(1);

    expectOk(await service.updateSettings({ dataRetentionPreference: 'session-only' }));

    // No shutdown, no crash: the file is already clear.
    expect(harness.repository.peek().sessions).toHaveLength(0);
    expect(harness.repository.peek().settings.dataRetentionPreference).toBe('session-only');
  });

  it('writes nothing about a session running under session-only', async () => {
    const { service } = harness;
    expectOk(await service.updateSettings({ dataRetentionPreference: 'session-only' }));
    expectOk(await service.start());
    await harness.work(61);

    // The dashboard still works from memory...
    expect(service.buildSnapshot().session).not.toBeNull();
    expect(service.buildSnapshot().recentInterventions).toHaveLength(1);
    // ...but nothing about it has reached the disk.
    const stored = harness.repository.peek();
    expect(stored.sessions).toHaveLength(0);
    expect(stored.interventions).toHaveLength(0);
  });

  it('removes crash-surviving records at startup under session-only', async () => {
    const { service } = harness;
    expectOk(await service.updateSettings({ dataRetentionPreference: 'session-only' }));

    // Simulate records that survived because the process was killed: write them
    // straight into the store, bypassing the service.
    const stored = harness.repository.peek();
    expectOk(
      await harness.repository.save({
        ...stored,
        sessions: [
          {
            id: 'survivor',
            startedAt: '2026-01-01T09:00:00.000Z',
            endedAt: null,
            status: 'active',
            activeDurationSeconds: 60,
            idleDurationSeconds: 0,
            meaningfulBreakCount: 0,
            cameraEnabled: false,
            mode: 'activity-only',
            closureReason: null,
            blinkCount: 0,
            validObservationSeconds: 0,
            continuousNearWorkSeconds: 60,
            longestContinuousNearWorkSeconds: 60,
            currentIdleRunSeconds: 0,
            breakCreditedForCurrentIdleRun: false,
            checkpointedAt: '2026-01-01T09:01:00.000Z',
          },
        ],
      }),
    );

    const restarted = createHarness({ initialState: harness.repository.peek() });
    expectOk(await restarted.service.initialize());

    expect(restarted.repository.peek().sessions).toHaveLength(0);
    expect(restarted.service.buildSnapshot().recentInterventions).toHaveLength(0);
  });

  it('prunes aged records the moment thirty-day retention is chosen', async () => {
    const { service } = harness;
    const stored = harness.repository.peek();
    expectOk(
      await harness.repository.save({
        ...stored,
        checkIns: [
          {
            id: 'ancient',
            recordedAt: '2020-01-01T09:00:00.000Z',
            sessionId: null,
            kind: 'ad-hoc' as const,
            overallDiscomfort: 1,
            dryness: 1,
            temporaryBlur: 1,
            focusingDifficulty: 1,
            headache: 1,
            optionalNotes: null,
          },
        ],
      }),
    );

    const restarted = createHarness({ initialState: harness.repository.peek() });
    expectOk(await restarted.service.initialize());
    expect(restarted.repository.peek().checkIns).toHaveLength(1);

    expectOk(await restarted.service.updateSettings({ dataRetentionPreference: 'thirty-days' }));
    expect(restarted.repository.peek().checkIns).toHaveLength(0);
    void service;
  });
});

describe('unreadable stored data', () => {
  it('blocks writes and offers deletion as the way out', async () => {
    const harness = createHarness();
    // Make the very first load fail the way a corrupt file would.
    harness.repository.load = () =>
      Promise.resolve({ ok: false, error: 'state.json is not valid JSON' });

    const initialized = await harness.service.initialize();
    expect(initialized.ok).toBe(false);
    expect(harness.service.isStorageBlocked()).toBe(true);
    expect(harness.service.buildSnapshot().storageError).toContain('not valid JSON');

    // Nothing may be written while the existing file is unreadable.
    const started = await harness.service.start();
    expect(started.ok).toBe(false);
    expect(started.ok ? '' : started.error).toContain('Delete all local data');

    const checkIn = await harness.service.submitCheckIn({
      overallDiscomfort: 1,
      dryness: 1,
      temporaryBlur: 1,
      focusingDifficulty: 1,
      headache: 1,
      optionalNotes: null,
    });
    expect(checkIn.ok).toBe(false);

    // Deleting is deliberately still allowed, and clears the blocked state.
    expectOk(await harness.service.deleteAllData());
    expect(harness.service.isStorageBlocked()).toBe(false);
    expect(harness.service.buildSnapshot().storageError).toBeNull();
    expectOk(await harness.service.start());
  });
});
