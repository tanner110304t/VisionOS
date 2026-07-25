import { describe, expect, it } from 'vitest';
import {
  applyTick,
  endSession,
  pauseSession,
  resumeSession,
  startSession,
  totalTrackedSeconds,
  type SessionRuntimeState,
} from '@core/sessions/sessionState';
import { START_TIME, testThresholds } from '../support/fixtures';

function newSession(): SessionRuntimeState {
  return startSession({ id: 'session-1', startedAt: START_TIME });
}

/** Advances a session by `seconds` one second at a time at a fixed idle level. */
function run(
  state: SessionRuntimeState,
  seconds: number,
  systemIdleSeconds: number,
): SessionRuntimeState {
  let current = state;
  for (let elapsed = 0; elapsed < seconds; elapsed += 1) {
    current = applyTick(
      current,
      { deltaSeconds: 1, systemIdleSeconds: systemIdleSeconds === 0 ? 0 : systemIdleSeconds },
      testThresholds,
    );
  }
  return current;
}

describe('session lifecycle', () => {
  it('starts active, with camera sensing off and no accumulated time', () => {
    const state = newSession();
    expect(state.session.status).toBe('active');
    expect(state.session.cameraEnabled).toBe(false);
    expect(state.session.mode).toBe('activity-only');
    expect(totalTrackedSeconds(state)).toBe(0);
  });

  it('refuses to pause a session that is not active', () => {
    const paused = pauseSession(newSession());
    expect(paused.ok).toBe(true);
    const twice = pauseSession(paused.ok ? paused.value : newSession());
    expect(twice).toEqual({ ok: false, error: 'Cannot pause a session that is paused.' });
  });

  it('refuses to resume a session that is already active', () => {
    expect(resumeSession(newSession())).toEqual({
      ok: false,
      error: 'Cannot resume a session that is active.',
    });
  });

  it('refuses to end a session twice', () => {
    const ended = endSession(newSession(), START_TIME);
    expect(ended.ok).toBe(true);
    const again = endSession(ended.ok ? ended.value : newSession(), START_TIME);
    expect(again).toEqual({ ok: false, error: 'Session has already ended.' });
  });

  it('records an end timestamp when ended', () => {
    const endedAt = new Date(START_TIME.getTime() + 5_000);
    const ended = endSession(newSession(), endedAt);
    expect(ended.ok && ended.value.session.endedAt).toBe(endedAt.toISOString());
  });
});

describe('duration accounting', () => {
  it('counts active seconds while the user is working', () => {
    const state = run(newSession(), 25, 0);
    expect(state.session.activeDurationSeconds).toBe(25);
    expect(state.session.idleDurationSeconds).toBe(0);
    expect(state.continuousNearWorkSeconds).toBe(25);
  });

  it('counts idle seconds once system idle time passes the threshold', () => {
    const state = run(newSession(), 8, 6);
    expect(state.session.idleDurationSeconds).toBe(8);
    expect(state.session.activeDurationSeconds).toBe(0);
  });

  it('accumulates nothing while paused', () => {
    const paused = pauseSession(run(newSession(), 10, 0));
    expect(paused.ok).toBe(true);
    if (!paused.ok) return;

    const afterPause = run(paused.value, 30, 0);
    expect(afterPause.session.activeDurationSeconds).toBe(10);
    expect(afterPause.session.idleDurationSeconds).toBe(0);
  });

  it('resumes accumulating after resume', () => {
    const paused = pauseSession(run(newSession(), 10, 0));
    expect(paused.ok).toBe(true);
    if (!paused.ok) return;
    const resumed = resumeSession(paused.value);
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;

    const afterResume = run(resumed.value, 5, 0);
    expect(afterResume.session.activeDurationSeconds).toBe(15);
  });

  it('ignores non-positive tick deltas', () => {
    const state = applyTick(
      newSession(),
      { deltaSeconds: 0, systemIdleSeconds: 0 },
      testThresholds,
    );
    expect(totalTrackedSeconds(state)).toBe(0);
  });

  it('tracks the longest uninterrupted stretch across breaks', () => {
    let state = run(newSession(), 40, 0);
    state = run(state, 12, 12); // a qualifying break resets the running count
    state = run(state, 15, 0);

    expect(state.longestContinuousNearWorkSeconds).toBe(40);
    expect(state.continuousNearWorkSeconds).toBe(15);
  });
});

describe('meaningful breaks', () => {
  it('credits a break once the idle stretch is long enough', () => {
    const state = run(newSession(), 12, 12);
    expect(state.session.meaningfulBreakCount).toBe(1);
    expect(state.continuousNearWorkSeconds).toBe(0);
  });

  it('does not credit a break for a short interruption', () => {
    const state = run(run(newSession(), 20, 0), 6, 6);
    expect(state.session.meaningfulBreakCount).toBe(0);
    expect(state.continuousNearWorkSeconds).toBe(20);
  });

  it('credits one break per idle stretch, not one per tick', () => {
    const state = run(newSession(), 30, 20);
    expect(state.session.meaningfulBreakCount).toBe(1);
  });

  it('credits a second break after work resumes in between', () => {
    let state = run(newSession(), 15, 15); // first break
    state = run(state, 10, 0); // back to work clears the credit
    state = run(state, 15, 15); // second break
    expect(state.session.meaningfulBreakCount).toBe(2);
  });
});
