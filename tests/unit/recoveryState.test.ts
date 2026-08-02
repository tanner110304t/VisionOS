import { describe, expect, it } from 'vitest';
import {
  assessRecovery,
  defaultRecoveryThresholds,
  type RecoveryInputs,
} from '@core/recovery/recoveryState';

/**
 * The adaptive state that replaced a fixed timer and the idea of a single
 * visual-load score.
 *
 * The properties worth protecting are less about the exact bands than about
 * what the state refuses to do: invent a finding from an absent camera, act on
 * a baseline that has not settled, or produce a recommendation it cannot
 * explain.
 */

function inputs(overrides: Partial<RecoveryInputs> = {}): RecoveryInputs {
  return {
    sessionActive: true,
    continuousNearWorkSeconds: 0,
    calibration: 'sufficient',
    completeBlinkShare: null,
    personalCompleteBlinkShare: null,
    secondsSinceLastBlink: null,
    blinksPerMinute: null,
    personalBlinksPerMinute: null,
    recentReportedDiscomfort: null,
    unresolvedRecommendations: 0,
    ...overrides,
  };
}

describe('absence is never a finding', () => {
  it('is normal when a session is running and nothing has accumulated', () => {
    const result = assessRecovery(inputs());
    expect(result.state).toBe('normal');
    expect(result.factors).toEqual([]);
  });

  it('does not read a missing blink rate as a low one', () => {
    // Privacy Mode, a denied camera, or a face out of frame. None of them is
    // evidence about how the user is blinking.
    const result = assessRecovery(inputs({ blinksPerMinute: null, personalBlinksPerMinute: 18 }));
    expect(result.state).toBe('normal');
  });

  it('does not read a missing completeness share as a decline', () => {
    const result = assessRecovery(
      inputs({ completeBlinkShare: null, personalCompleteBlinkShare: 0.8 }),
    );
    expect(result.factors).toEqual([]);
  });

  it('reports nothing observable only when there is genuinely nothing', () => {
    const result = assessRecovery(inputs({ sessionActive: false, calibration: 'not-started' }));
    expect(result.state).toBe('signal-unavailable');
  });
});

describe('the camera is optional, and the clock is not', () => {
  it('still recommends recovery from time alone when the camera is unavailable', () => {
    // Privacy Mode has to be a usable product, not a degraded one that never
    // says anything.
    const result = assessRecovery(
      inputs({ calibration: 'not-started', continuousNearWorkSeconds: 75 * 60 }),
    );
    expect(result.state).toBe('recovery-recommended');
    expect(result.cameraSignalsSuppressed).toBe(true);
    expect(result.factors.map((factor) => factor.code)).toContain('continuous-near-work');
  });

  it('suppresses every camera-derived factor while the baseline is warming up', () => {
    const result = assessRecovery(
      inputs({
        calibration: 'learning',
        secondsSinceLastBlink: 120,
        completeBlinkShare: 0.2,
        personalCompleteBlinkShare: 0.9,
      }),
    );
    expect(result.factors.every((factor) => !factor.cameraDerived)).toBe(true);
  });

  it('suppresses them again while the baseline is being rebuilt', () => {
    const result = assessRecovery(
      inputs({ calibration: 'recalibrating', secondsSinceLastBlink: 120 }),
    );
    expect(result.cameraSignalsSuppressed).toBe(true);
    expect(result.factors).toEqual([]);
  });

  it('admits camera factors once calibration is sufficient', () => {
    const result = assessRecovery(
      inputs({ calibration: 'sufficient', secondsSinceLastBlink: 120 }),
    );
    expect(result.factors.map((factor) => factor.code)).toContain('long-time-since-blink');
  });
});

describe('the factors that build load', () => {
  it('starts counting continuous near work at the configured point, not before', () => {
    const before = assessRecovery(
      inputs({
        continuousNearWorkSeconds: defaultRecoveryThresholds.nearWorkContributesAfterSeconds - 60,
      }),
    );
    const after = assessRecovery(
      inputs({
        continuousNearWorkSeconds: defaultRecoveryThresholds.nearWorkContributesAfterSeconds + 60,
      }),
    );
    expect(before.factors).toEqual([]);
    expect(after.factors.map((factor) => factor.code)).toContain('continuous-near-work');
  });

  it('reads a fall in complete-blink share against the user’s own share', () => {
    const result = assessRecovery(
      inputs({ completeBlinkShare: 0.4, personalCompleteBlinkShare: 0.8 }),
    );
    const factor = result.factors.find((item) => item.code === 'blink-completeness-declining');
    expect(factor).toBeDefined();
    expect(factor?.cameraDerived).toBe(true);
  });

  it('ignores a completeness share that has not fallen', () => {
    const result = assessRecovery(
      inputs({ completeBlinkShare: 0.78, personalCompleteBlinkShare: 0.8 }),
    );
    expect(result.factors).toEqual([]);
  });

  it('weights completeness above rate, because rate is the weaker signal', () => {
    const completeness = assessRecovery(
      inputs({ completeBlinkShare: 0.4, personalCompleteBlinkShare: 0.8 }),
    ).factors[0];
    const rate = assessRecovery(inputs({ blinksPerMinute: 9, personalBlinksPerMinute: 18 }))
      .factors[0];

    expect(completeness?.weight ?? 0).toBeGreaterThan(rate?.weight ?? 1);
  });

  it('takes a reported symptom seriously without a camera', () => {
    const result = assessRecovery(inputs({ recentReportedDiscomfort: 8 }));
    const factor = result.factors.find((item) => item.code === 'recent-symptom-report');
    expect(factor?.cameraDerived).toBe(false);
  });

  it('builds before it recommends', () => {
    const result = assessRecovery(inputs({ blinksPerMinute: 9, personalBlinksPerMinute: 18 }));
    expect(result.state).toBe('load-building');
  });
});

describe('persistence', () => {
  it('escalates only once recovery is already being recommended', () => {
    // A run of unresolved prompts that is no longer recurring is history.
    const quiet = assessRecovery(inputs({ unresolvedRecommendations: 5 }));
    expect(quiet.state).toBe('normal');
  });

  it('reports a persistent pattern when recommendations keep going unresolved', () => {
    const result = assessRecovery(
      inputs({ continuousNearWorkSeconds: 75 * 60, unresolvedRecommendations: 4 }),
    );
    expect(result.state).toBe('persistent-pattern');
  });

  it('contributes no weight of its own, so history cannot manufacture a state', () => {
    const result = assessRecovery(
      inputs({ continuousNearWorkSeconds: 75 * 60, unresolvedRecommendations: 4 }),
    );
    const factor = result.factors.find(
      (item) => item.code === 'repeated-unresolved-recommendations',
    );
    expect(factor?.weight).toBe(0);
  });
});

describe('every state can explain itself', () => {
  it('names the cause in the sentence it will be shown with', () => {
    const result = assessRecovery(inputs({ continuousNearWorkSeconds: 72 * 60 }));
    expect(result.explanation).toContain('Recovery recommended because');
    expect(result.explanation).toContain('72 minutes');
  });

  it('never produces a recommendation without a factor behind it', () => {
    const recommended = assessRecovery(inputs({ continuousNearWorkSeconds: 75 * 60 }));
    expect(recommended.state).toBe('recovery-recommended');
    expect(recommended.factors.some((factor) => factor.weight > 0)).toBe(true);
  });

  it('names at most two causes, because a list of five is a defence', () => {
    const result = assessRecovery(
      inputs({
        continuousNearWorkSeconds: 90 * 60,
        recentReportedDiscomfort: 9,
        secondsSinceLastBlink: 120,
        completeBlinkShare: 0.2,
        personalCompleteBlinkShare: 0.9,
        blinksPerMinute: 4,
        personalBlinksPerMinute: 18,
      }),
    );
    expect(result.factors.length).toBeGreaterThan(2);
    expect(result.explanation.split(', and ').length).toBeLessThanOrEqual(2);
  });

  it('orders factors strongest first, so the interface can show the top one', () => {
    const result = assessRecovery(
      inputs({
        continuousNearWorkSeconds: 90 * 60,
        blinksPerMinute: 16,
        personalBlinksPerMinute: 18,
      }),
    );
    const weights = result.factors.map((factor) => factor.weight);
    expect([...weights].sort((left, right) => right - left)).toEqual(weights);
  });
});
