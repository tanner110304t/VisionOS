import { describe, expect, it } from 'vitest';
import type { PersistedState } from '@shared/types/domain';
import { makeCheckIn, makeIntervention, makeSession, makeSettings } from '../support/fixtures';
import { createHarness, expectOk } from '../support/harness';

function stateWith(overrides: Partial<PersistedState> = {}): PersistedState {
  return {
    settings: makeSettings(),
    sessions: [],
    interventions: [],
    checkIns: [],
    ...overrides,
  };
}

/** A session that was running when the application stopped abruptly. */
const crashedSession = makeSession({
  id: 'crashed',
  status: 'active',
  endedAt: null,
  closureReason: null,
  activeDurationSeconds: 300,
  idleDurationSeconds: 30,
  longestContinuousNearWorkSeconds: 300,
  checkpointedAt: '2026-01-01T09:20:00.000Z',
});

describe('reconciling a session that was interrupted', () => {
  it('closes an active session as interrupted, at its last checkpoint', async () => {
    const harness = createHarness({ initialState: stateWith({ sessions: [crashedSession] }) });
    expectOk(await harness.service.initialize());

    const stored = harness.repository.peek().sessions[0];
    expect(stored?.status).toBe('interrupted');
    expect(stored?.closureReason).toBe('interrupted-no-clean-shutdown');
    expect(stored?.endedAt).toBe('2026-01-01T09:20:00.000Z');
  });

  it('closes a paused session the same way', async () => {
    const harness = createHarness({
      initialState: stateWith({
        sessions: [
          makeSession({ id: 'paused', status: 'paused', endedAt: null, closureReason: null }),
        ],
      }),
    });
    expectOk(await harness.service.initialize());

    expect(harness.repository.peek().sessions[0]?.status).toBe('interrupted');
  });

  it('never resumes monitoring by itself', async () => {
    const harness = createHarness({ initialState: stateWith({ sessions: [crashedSession] }) });
    expectOk(await harness.service.initialize());

    expect(harness.service.isMonitoringActive()).toBe(false);
    expect(harness.service.hasActiveSession()).toBe(false);
    expect(harness.service.buildSnapshot().session).toBeNull();
  });

  it('does not count time between the last checkpoint and the restart', async () => {
    const harness = createHarness({ initialState: stateWith({ sessions: [crashedSession] }) });
    expectOk(await harness.service.initialize());

    const stored = harness.repository.peek().sessions[0];
    // The durations are exactly what the checkpoint recorded, not padded out to
    // the restart time.
    expect(stored?.activeDurationSeconds).toBe(300);
    expect(stored?.idleDurationSeconds).toBe(30);
  });

  it('leaves an already-closed session alone', async () => {
    const ended = makeSession({ id: 'clean', status: 'ended' });
    const harness = createHarness({ initialState: stateWith({ sessions: [ended] }) });
    expectOk(await harness.service.initialize());

    expect(harness.repository.peek().sessions[0]).toEqual(ended);
  });

  it('is idempotent across repeated startups', async () => {
    const first = createHarness({ initialState: stateWith({ sessions: [crashedSession] }) });
    expectOk(await first.service.initialize());
    const afterFirst = first.repository.peek();

    const second = createHarness({ initialState: afterFirst });
    expectOk(await second.service.initialize());

    expect(second.repository.peek().sessions).toEqual(afterFirst.sessions);
  });

  it('discards a stale pending suggestion rather than resurrecting it', async () => {
    const harness = createHarness({
      initialState: stateWith({
        sessions: [crashedSession],
        interventions: [makeIntervention({ sessionId: 'crashed', response: 'pending' })],
      }),
    });
    expectOk(await harness.service.initialize());

    expect(harness.service.buildSnapshot().pendingIntervention).toBeNull();
  });
});

describe('checkpointing while a session runs', () => {
  it('writes the running counters at the configured cadence', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());

    await harness.work(10);

    const stored = harness.repository.peek().sessions[0];
    expect(stored?.activeDurationSeconds).toBe(10);
    expect(stored?.continuousNearWorkSeconds).toBe(10);
    expect(stored?.checkpointedAt).not.toBe(stored?.startedAt);
  });

  it('does not write on every tick', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());

    const before = harness.repository.saveCount;
    await harness.work(9);

    // Nine one-second ticks, checkpoint cadence of ten seconds: no write yet.
    expect(harness.repository.saveCount).toBe(before);
  });

  it('flushes immediately when a session is paused', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());
    await harness.work(4);
    expectOk(await harness.service.pause());

    const stored = harness.repository.peek().sessions[0];
    expect(stored?.status).toBe('paused');
    expect(stored?.activeDurationSeconds).toBe(4);
  });

  it('flushes immediately when a suggestion is delivered', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());
    await harness.work(61);

    expect(harness.repository.peek().interventions).toHaveLength(1);
  });

  it('recovers the counters that were checkpointed', async () => {
    const first = createHarness();
    expectOk(await first.service.initialize());
    expectOk(await first.service.start());
    await first.work(30);

    // Simulate an abrupt stop: no shutdown, just a fresh process on the same data.
    const second = createHarness({ initialState: first.repository.peek() });
    expectOk(await second.service.initialize());

    const recovered = second.repository.peek().sessions[0];
    expect(recovered?.status).toBe('interrupted');
    expect(recovered?.activeDurationSeconds).toBe(30);
    expect(recovered?.longestContinuousNearWorkSeconds).toBe(30);
  });
});

describe('the last session summary survives a restart', () => {
  it('is derived from stored sessions rather than held only in memory', async () => {
    const first = createHarness();
    expectOk(await first.service.initialize());
    expectOk(await first.service.start());
    await first.work(30);
    expectOk(
      await first.service.submitCheckIn({
        overallDiscomfort: 3,
        dryness: 3,
        temporaryBlur: 3,
        focusingDifficulty: 3,
        headache: 3,
        optionalNotes: null,
      }),
    );
    expectOk(await first.service.end());

    const summaryBefore = first.service.buildSnapshot().lastSessionSummary;
    expect(summaryBefore).not.toBeNull();

    const second = createHarness({ initialState: first.repository.peek() });
    expectOk(await second.service.initialize());

    const summaryAfter = second.service.buildSnapshot().lastSessionSummary;
    expect(summaryAfter?.session.id).toBe(summaryBefore?.session.id);
    expect(summaryAfter?.longestContinuousNearWorkSeconds).toBe(30);
    expect(summaryAfter?.checkInCount).toBe(1);
  });

  it('reports an interrupted session as the last session', async () => {
    const harness = createHarness({ initialState: stateWith({ sessions: [crashedSession] }) });
    expectOk(await harness.service.initialize());

    const summary = harness.service.buildSnapshot().lastSessionSummary;
    expect(summary?.session.status).toBe('interrupted');
    expect(summary?.session.closureReason).toBe('interrupted-no-clean-shutdown');
  });

  it('picks the most recently closed session', async () => {
    const harness = createHarness({
      initialState: stateWith({
        sessions: [
          makeSession({ id: 'older', endedAt: '2026-01-01T10:00:00.000Z' }),
          makeSession({ id: 'newer', endedAt: '2026-01-02T10:00:00.000Z' }),
        ],
      }),
    });
    expectOk(await harness.service.initialize());

    expect(harness.service.buildSnapshot().lastSessionSummary?.session.id).toBe('newer');
  });
});

describe('retention applies to recovered history', () => {
  it('drops an interrupted session once it ages out', async () => {
    const harness = createHarness({
      initialState: stateWith({
        settings: makeSettings({ dataRetentionPreference: 'thirty-days' }),
        sessions: [
          makeSession({
            id: 'ancient',
            status: 'active',
            endedAt: null,
            closureReason: null,
            startedAt: '2020-01-01T09:00:00.000Z',
            checkpointedAt: '2020-01-01T09:30:00.000Z',
          }),
        ],
        checkIns: [makeCheckIn({ recordedAt: '2020-01-01T09:30:00.000Z' })],
      }),
    });
    expectOk(await harness.service.initialize());

    const stored = harness.repository.peek();
    expect(stored.sessions).toHaveLength(0);
    expect(stored.checkIns).toHaveLength(0);
  });
});
