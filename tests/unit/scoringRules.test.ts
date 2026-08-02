import { describe, expect, it } from 'vitest';
import { evaluateLoads } from '@core/scoring';
import { evaluateNearWorkLoad } from '@core/scoring/nearWorkRules';
import {
  applyTick,
  pauseSession,
  startSession,
  type SessionRuntimeState,
} from '@core/sessions/sessionState';
import { START_TIME, testThresholds } from '../support/fixtures';

function workedFor(seconds: number): SessionRuntimeState {
  let state = startSession({ id: 'session-1', startedAt: START_TIME });
  for (let elapsed = 0; elapsed < seconds; elapsed += 1) {
    state = applyTick(state, { deltaSeconds: 1, systemIdleSeconds: 0 }, testThresholds);
  }
  return state;
}

describe('near-work rule transitions', () => {
  it('is unavailable when no session is running', () => {
    const status = evaluateNearWorkLoad(null, testThresholds, START_TIME);
    expect(status.state).toBe('unavailable');
    expect(status.confidence).toBeNull();
  });

  it('is unavailable while paused, and says so', () => {
    const paused = pauseSession(workedFor(40));
    expect(paused.ok).toBe(true);
    if (!paused.ok) return;

    const status = evaluateNearWorkLoad(paused.value, testThresholds, START_TIME);
    expect(status.state).toBe('unavailable');
    expect(status.explanation).toContain('paused');
  });

  it('is low below the moderate threshold', () => {
    expect(evaluateNearWorkLoad(workedFor(29), testThresholds, START_TIME).state).toBe('low');
  });

  it('becomes moderate exactly at the moderate threshold', () => {
    expect(evaluateNearWorkLoad(workedFor(30), testThresholds, START_TIME).state).toBe('moderate');
  });

  it('stays moderate below the elevated threshold', () => {
    expect(evaluateNearWorkLoad(workedFor(59), testThresholds, START_TIME).state).toBe('moderate');
  });

  it('becomes elevated exactly at the elevated threshold', () => {
    expect(evaluateNearWorkLoad(workedFor(60), testThresholds, START_TIME).state).toBe('elevated');
  });

  it('drops back to low after a qualifying break', () => {
    let state = workedFor(70);
    expect(evaluateNearWorkLoad(state, testThresholds, START_TIME).state).toBe('elevated');

    for (let elapsed = 0; elapsed < 12; elapsed += 1) {
      state = applyTick(state, { deltaSeconds: 1, systemIdleSeconds: 12 }, testThresholds);
    }
    expect(evaluateNearWorkLoad(state, testThresholds, START_TIME).state).toBe('low');
  });

  it('always names the inputs that produced the state', () => {
    const status = evaluateNearWorkLoad(workedFor(65), testThresholds, START_TIME);
    expect(
      status.contributingSignals.some((signal) => signal.includes('continuous near-work')),
    ).toBe(true);
    expect(status.contributingSignals.some((signal) => signal.includes('elevated threshold'))).toBe(
      true,
    );
    expect(status.isSimulated).toBe(false);
  });
});

describe('blink and ergonomic load without sensors', () => {
  it('reports blink load as unavailable and never simulated', () => {
    const loads = evaluateLoads({
      state: workedFor(120),
      thresholds: testThresholds,
      mockSensorsEnabled: false,
      now: START_TIME,
    });
    expect(loads.blink.state).toBe('unavailable');
    expect(loads.blink.isSimulated).toBe(false);
    // The reason changed with blink monitoring: it is no longer "there is no
    // camera" but "there is no tested rule for turning blinks into a load
    // level". Asserting the honest reason keeps the copy from drifting back to
    // a claim that is no longer true.
    expect(loads.blink.explanation).toMatch(/not summarised into a load level/i);
    expect(loads.blink.explanation).not.toMatch(/not available in this version/i);
  });

  it('reports ergonomic load as unavailable unless mock sensors are enabled', () => {
    const loads = evaluateLoads({
      state: workedFor(120),
      thresholds: testThresholds,
      mockSensorsEnabled: false,
      now: START_TIME,
    });
    expect(loads.ergonomic.state).toBe('unavailable');
    expect(loads.ergonomic.isSimulated).toBe(false);
  });

  it('flags every mock ergonomic value as simulated', () => {
    const loads = evaluateLoads({
      state: workedFor(120),
      thresholds: testThresholds,
      mockSensorsEnabled: true,
      now: START_TIME,
    });
    expect(loads.ergonomic.state).toBe('elevated');
    expect(loads.ergonomic.isSimulated).toBe(true);
    expect(loads.ergonomic.explanation).toContain('Simulated');
  });

  it('never enables mock data for blink load', () => {
    const loads = evaluateLoads({
      state: workedFor(120),
      thresholds: testThresholds,
      mockSensorsEnabled: true,
      now: START_TIME,
    });
    expect(loads.blink.state).toBe('unavailable');
    expect(loads.blink.isSimulated).toBe(false);
  });
});
