// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { describeToday, minutesSinceLastRecovery } from '@renderer/app/todayState';
import { makeSnapshot } from './support/fakeApi';

/**
 * Which situation Today is in, and therefore what its one primary action is.
 *
 * The precedence between these is the whole point of the module: a screen with
 * two things competing to be the primary action has none, and the order in
 * which they outrank each other is a product decision worth asserting rather
 * than a chain of conditionals that happens to read top to bottom.
 */

function activeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: 'session-1',
    startedAt: '2026-01-01T09:00:00.000Z',
    endedAt: null,
    status: 'active' as const,
    activeDurationSeconds: 600,
    idleDurationSeconds: 0,
    meaningfulBreakCount: 0,
    cameraEnabled: false,
    mode: 'activity-only' as const,
    closureReason: null,
    ...overrides,
  };
}

function pending(overrides: Record<string, unknown> = {}) {
  return {
    id: 'intervention-1',
    sessionId: 'session-1',
    type: 'distance-viewing-reset' as const,
    reason: 'You have worked for about 46 minutes without a break.',
    trigger: 'continuous-near-work' as const,
    suggestedDurationSeconds: 20,
    deliveredAt: '2026-01-01T09:30:00.000Z',
    respondedAt: null,
    response: 'pending' as const,
    notificationStatus: 'not-attempted' as const,
    snoozedUntil: null,
    postInterventionRating: null,
    origin: 'automatic' as const,
    perceivedRelief: null,
    wasDisruptive: null,
    ...overrides,
  };
}

describe('situation precedence', () => {
  it('puts a waiting suggestion above everything else', () => {
    // Even with monitoring switched off — which is otherwise the most
    // restrictive state — an unanswered suggestion is the thing to deal with.
    const result = describeToday(
      makeSnapshot({
        pendingIntervention: pending(),
        settings: { ...makeSnapshot().settings, monitoringEnabled: false },
      }),
    );
    expect(result.situation).toBe('recovery-suggested');
    expect(result.primaryAction.kind).toBe('open-rescue');
  });

  it('shows the suggestion’s own reason rather than a generic sentence', () => {
    const result = describeToday(
      makeSnapshot({ pendingIntervention: pending({ reason: 'Because of X.' }) }),
    );
    expect(result.detail).toBe('Because of X.');
  });

  it('sends the user to settings when monitoring is switched off', () => {
    const result = describeToday(
      makeSnapshot({ settings: { ...makeSnapshot().settings, monitoringEnabled: false } }),
    );
    expect(result.situation).toBe('monitoring-disabled');
    expect(result.primaryAction.kind).toBe('open-settings');
    expect(result.headline).toMatch(/turned off/i);
  });

  it('offers Resume for a paused session', () => {
    const result = describeToday(makeSnapshot({ session: activeSession({ status: 'paused' }) }));
    expect(result.situation).toBe('paused');
    expect(result.primaryAction.kind).toBe('resume');
    expect(result.detail).toMatch(/nothing is being observed/i);
  });

  it('offers Pause for a running session', () => {
    const result = describeToday(makeSnapshot({ session: activeSession() }));
    expect(result.situation).toBe('monitoring');
    expect(result.primaryAction.kind).toBe('pause');
  });

  it('offers Start when nothing is running', () => {
    const result = describeToday(makeSnapshot());
    expect(result.situation).toBe('idle');
    expect(result.primaryAction.kind).toBe('start');
    expect(result.detail).toMatch(/nothing is being observed/i);
  });

  it('treats an ended session as idle rather than as a running one', () => {
    const result = describeToday(
      makeSnapshot({
        session: activeSession({ status: 'ended', endedAt: '2026-01-01T10:00:00.000Z' }),
      }),
    );
    expect(result.situation).toBe('idle');
  });
});

describe('the running headline', () => {
  it('does not claim a duration in the first minute', () => {
    const result = describeToday(
      makeSnapshot({ session: activeSession(), currentSessionElapsedSeconds: 30 }),
    );
    expect(result.headline).toMatch(/just started/i);
  });

  it('reports whole minutes, singular and plural', () => {
    const one = describeToday(
      makeSnapshot({ session: activeSession(), currentSessionElapsedSeconds: 60 }),
    );
    expect(one.headline).toContain('1 minute into');

    const many = describeToday(
      makeSnapshot({ session: activeSession(), currentSessionElapsedSeconds: 45 * 60 }),
    );
    expect(many.headline).toContain('45 minutes into');
  });
});

describe('time since the last recovery', () => {
  const now = new Date('2026-01-01T10:00:00.000Z');

  it('is null when nothing has been completed', () => {
    expect(minutesSinceLastRecovery(makeSnapshot(), now)).toBeNull();
  });

  it('ignores a dismissal, because no break happened', () => {
    const snapshot = makeSnapshot({
      recentInterventions: [
        pending({ response: 'dismissed', respondedAt: '2026-01-01T09:50:00.000Z' }),
      ],
    });
    expect(minutesSinceLastRecovery(snapshot, now)).toBeNull();
  });

  it('uses the most recent completion when there are several', () => {
    const snapshot = makeSnapshot({
      recentInterventions: [
        pending({ id: 'a', response: 'completed', respondedAt: '2026-01-01T09:00:00.000Z' }),
        pending({ id: 'b', response: 'completed', respondedAt: '2026-01-01T09:45:00.000Z' }),
      ],
    });
    expect(minutesSinceLastRecovery(snapshot, now)).toBe(15);
  });

  it('skips a completion whose timestamp cannot be parsed', () => {
    const snapshot = makeSnapshot({
      recentInterventions: [pending({ response: 'completed', respondedAt: 'not a date' })],
    });
    expect(minutesSinceLastRecovery(snapshot, now)).toBeNull();
  });
});
