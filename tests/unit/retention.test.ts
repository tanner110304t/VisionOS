import { describe, expect, it } from 'vitest';
import type { PersistedState } from '@shared/types/domain';
import { applyRetention, THIRTY_DAYS_MS } from '@core/privacy/retention';
import { makeCheckIn, makeIntervention, makeSession, makeSettings } from '../support/fixtures';

const NOW = new Date('2026-03-01T12:00:00.000Z');
const cutoffIso = new Date(NOW.getTime() - THIRTY_DAYS_MS).toISOString();
const justInsideIso = new Date(NOW.getTime() - THIRTY_DAYS_MS + 1000).toISOString();
const justOutsideIso = new Date(NOW.getTime() - THIRTY_DAYS_MS - 1000).toISOString();

function stateWith(overrides: Partial<PersistedState> = {}): PersistedState {
  return {
    settings: makeSettings(),
    sessions: [],
    interventions: [],
    checkIns: [],
    ...overrides,
  };
}

describe('keep-until-deleted', () => {
  it('keeps every record', () => {
    const state = stateWith({
      sessions: [makeSession({ endedAt: justOutsideIso })],
      interventions: [makeIntervention({ deliveredAt: justOutsideIso })],
      checkIns: [makeCheckIn({ recordedAt: justOutsideIso })],
    });
    const outcome = applyRetention(state, 'keep-until-deleted', NOW);

    expect(outcome.changed).toBe(false);
    expect(outcome.state.sessions).toHaveLength(1);
    expect(outcome.state.interventions).toHaveLength(1);
    expect(outcome.state.checkIns).toHaveLength(1);
  });
});

describe('session-only', () => {
  it('removes every record type but keeps settings', () => {
    const state = stateWith({
      sessions: [makeSession()],
      interventions: [makeIntervention()],
      checkIns: [makeCheckIn()],
      settings: makeSettings({ interventionMode: 'assist' }),
    });
    const outcome = applyRetention(state, 'session-only', NOW);

    expect(outcome.changed).toBe(true);
    expect(outcome.state.sessions).toHaveLength(0);
    expect(outcome.state.interventions).toHaveLength(0);
    expect(outcome.state.checkIns).toHaveLength(0);
    // The preference itself has to survive, or it could not be honoured again.
    expect(outcome.state.settings.interventionMode).toBe('assist');
  });

  it('reports no change when there was nothing to remove', () => {
    expect(applyRetention(stateWith(), 'session-only', NOW).changed).toBe(false);
  });
});

describe('thirty-day retention', () => {
  it('applies to sessions, interventions and check-ins alike', () => {
    const state = stateWith({
      sessions: [
        makeSession({ id: 'old', endedAt: justOutsideIso }),
        makeSession({ id: 'recent', endedAt: justInsideIso }),
      ],
      interventions: [
        makeIntervention({ id: 'old', deliveredAt: justOutsideIso }),
        makeIntervention({ id: 'recent', deliveredAt: justInsideIso }),
      ],
      checkIns: [
        makeCheckIn({ id: 'old', recordedAt: justOutsideIso }),
        makeCheckIn({ id: 'recent', recordedAt: justInsideIso }),
      ],
    });

    const outcome = applyRetention(state, 'thirty-days', NOW);

    expect(outcome.changed).toBe(true);
    expect(outcome.removed).toEqual({ sessions: 1, interventions: 1, checkIns: 1 });
    expect(outcome.state.sessions.map((item) => item.id)).toEqual(['recent']);
    expect(outcome.state.interventions.map((item) => item.id)).toEqual(['recent']);
    expect(outcome.state.checkIns.map((item) => item.id)).toEqual(['recent']);
  });

  it('keeps a record sitting exactly on the cutoff', () => {
    const state = stateWith({ checkIns: [makeCheckIn({ recordedAt: cutoffIso })] });
    expect(applyRetention(state, 'thirty-days', NOW).state.checkIns).toHaveLength(1);
  });

  it('removes a record one second older than the cutoff', () => {
    const state = stateWith({ checkIns: [makeCheckIn({ recordedAt: justOutsideIso })] });
    expect(applyRetention(state, 'thirty-days', NOW).state.checkIns).toHaveLength(0);
  });

  it('ages a session by when it ended, not when it started', () => {
    // Started long ago, finished yesterday: still within retention.
    const state = stateWith({
      sessions: [
        makeSession({
          startedAt: '2026-01-01T09:00:00.000Z',
          endedAt: '2026-02-28T09:00:00.000Z',
        }),
      ],
    });
    expect(applyRetention(state, 'thirty-days', NOW).state.sessions).toHaveLength(1);
  });

  it('ages an unfinished session by when it started', () => {
    const state = stateWith({
      sessions: [makeSession({ status: 'active', endedAt: null, startedAt: justOutsideIso })],
    });
    expect(applyRetention(state, 'thirty-days', NOW).state.sessions).toHaveLength(0);
  });

  it('never destroys a record whose timestamp cannot be parsed', () => {
    const state = stateWith({ checkIns: [makeCheckIn({ recordedAt: 'not-a-date' })] });
    expect(applyRetention(state, 'thirty-days', NOW).state.checkIns).toHaveLength(1);
  });

  it('does not mutate the state it was given', () => {
    const state = stateWith({ checkIns: [makeCheckIn({ recordedAt: justOutsideIso })] });
    applyRetention(state, 'thirty-days', NOW);
    expect(state.checkIns).toHaveLength(1);
  });
});
