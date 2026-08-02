import { describe, expect, it } from 'vitest';
import {
  calibrationBlocksCameraSignals,
  describeCalibration,
  type CalibrationInputs,
} from '@core/vision/calibrationState';
import {
  assessRedFlags,
  assessSymptomGuidance,
  combineGuidance,
  hasAnyRedFlag,
  noRedFlags,
  PROMPT_EVALUATION_MESSAGE,
  ROUTINE_EXAMINATION_MESSAGE,
  type SymptomHistoryInput,
} from '@core/recovery/symptomGuidance';

/* ------------------------------------------------------------- calibration */

function calibration(overrides: Partial<CalibrationInputs> = {}): CalibrationInputs {
  return {
    hasValidObservation: true,
    leftReady: true,
    rightReady: true,
    relearning: false,
    recentGoodRatio: 1,
    ...overrides,
  };
}

describe('calibration status', () => {
  it('reports nothing started before any usable observation', () => {
    const snapshot = describeCalibration(
      calibration({ hasValidObservation: false, leftReady: false, rightReady: false }),
      0,
    );
    expect(snapshot.status).toBe('not-started');
  });

  it('reports learning during warm-up, with progress', () => {
    const snapshot = describeCalibration(calibration({ leftReady: false }), 0.5);
    expect(snapshot.status).toBe('learning');
    expect(snapshot.progress).toBe(0.5);
  });

  it('waits for both eyes, not just one', () => {
    // An asymmetric warm-up is still a warm-up: a reading combining a settled
    // eye with an unsettled one is not on a common scale.
    expect(describeCalibration(calibration({ rightReady: false }), 0.9).status).toBe('learning');
  });

  it('reports sufficient once both baselines exist and the signal is steady', () => {
    const snapshot = describeCalibration(calibration(), 1);
    expect(snapshot.status).toBe('sufficient');
    expect(snapshot.manualResetSuggested).toBe(false);
  });

  it('reports low confidence when the view keeps changing', () => {
    const snapshot = describeCalibration(calibration({ recentGoodRatio: 0.3 }), 1);
    expect(snapshot.status).toBe('low-confidence');
    // The one case the user can actually act on.
    expect(snapshot.manualResetSuggested).toBe(true);
  });

  it('reports recalibrating above everything else', () => {
    // A baseline being rebuilt is not a baseline, so nothing else about it
    // matters yet.
    const snapshot = describeCalibration(
      calibration({ relearning: true, leftReady: false, recentGoodRatio: 0 }),
      0.2,
    );
    expect(snapshot.status).toBe('recalibrating');
  });

  it('always carries a sentence the interface can show', () => {
    for (const inputs of [
      calibration({ hasValidObservation: false }),
      calibration({ leftReady: false }),
      calibration(),
      calibration({ recentGoodRatio: 0 }),
      calibration({ relearning: true }),
    ]) {
      expect(describeCalibration(inputs, 0.5).explanation.length).toBeGreaterThan(0);
    }
  });

  it('blocks camera-derived reasoning in exactly the unsettled states', () => {
    expect(calibrationBlocksCameraSignals('not-started')).toBe(true);
    expect(calibrationBlocksCameraSignals('learning')).toBe(true);
    expect(calibrationBlocksCameraSignals('recalibrating')).toBe(true);
    expect(calibrationBlocksCameraSignals('sufficient')).toBe(false);
    // Usable but indicative. Blocking here would make an imperfect view
    // equivalent to no view at all, which it is not.
    expect(calibrationBlocksCameraSignals('low-confidence')).toBe(false);
  });
});

/* ---------------------------------------------------------------- guidance */

function history(overrides: Partial<SymptomHistoryInput> = {}): SymptomHistoryInput {
  return {
    recentCheckIns: [],
    reportedWorseCount: 0,
    nowMs: Date.parse('2026-07-28T12:00:00.000Z'),
    ...overrides,
  };
}

function checkIn(daysAgo: number, discomfort: number, blur = 0) {
  return {
    recordedAtMs: Date.parse('2026-07-28T12:00:00.000Z') - daysAgo * 24 * 60 * 60 * 1000,
    overallDiscomfort: discomfort,
    temporaryBlur: blur,
  };
}

describe('routine guidance', () => {
  it('says nothing by default', () => {
    const guidance = assessSymptomGuidance(history());
    expect(guidance.level).toBe('none');
    expect(guidance.message).toBeNull();
  });

  it('says nothing about one bad afternoon', () => {
    const guidance = assessSymptomGuidance(
      history({ recentCheckIns: [checkIn(0, 9), checkIn(0, 8)] }),
    );
    expect(guidance.level).toBe('none');
  });

  it('suggests an examination once discomfort recurs across the window', () => {
    const guidance = assessSymptomGuidance(
      history({ recentCheckIns: [checkIn(1, 7), checkIn(3, 8), checkIn(5, 7)] }),
    );
    expect(guidance.level).toBe('routine-examination-suggested');
    expect(guidance.message).toBe(ROUTINE_EXAMINATION_MESSAGE);
    expect(guidance.reasons).toContain('recurring-elevated-symptoms');
  });

  it('ignores check-ins that have aged out of the window', () => {
    const guidance = assessSymptomGuidance(
      history({ recentCheckIns: [checkIn(30, 9), checkIn(40, 9), checkIn(50, 9)] }),
    );
    expect(guidance.level).toBe('none');
  });

  it('notices persistent blur separately from general discomfort', () => {
    const guidance = assessSymptomGuidance(
      history({ recentCheckIns: [checkIn(1, 2, 8), checkIn(2, 2, 7), checkIn(4, 2, 9)] }),
    );
    expect(guidance.reasons).toContain('persistent-blur');
  });

  it('notices repeated worse outcomes after recovery attempts', () => {
    const guidance = assessSymptomGuidance(history({ reportedWorseCount: 3 }));
    expect(guidance.level).toBe('routine-examination-suggested');
    expect(guidance.reasons).toContain('repeated-worse-after-recovery');
  });

  it('does not diagnose anything, and its copy is a fixed string', () => {
    const guidance = assessSymptomGuidance(history({ reportedWorseCount: 5 }));
    expect(guidance.message).toBe(ROUTINE_EXAMINATION_MESSAGE);
    expect(guidance.message).not.toMatch(/dry eye|syndrome|disease|diagnos/i);
  });
});

describe('red flags', () => {
  it('reports none when nothing was reported', () => {
    expect(assessRedFlags(noRedFlags()).level).toBe('none');
    expect(hasAnyRedFlag(noRedFlags())).toBe(false);
  });

  it('escalates on any single flag, with no weighing', () => {
    for (const key of Object.keys(noRedFlags()) as (keyof ReturnType<typeof noRedFlags>)[]) {
      const report = { ...noRedFlags(), [key]: true };
      const guidance = assessRedFlags(report);
      expect(guidance.level).toBe('prompt-evaluation-suggested');
      expect(guidance.message).toBe(PROMPT_EVALUATION_MESSAGE);
    }
  });

  it('tells the user to contact a professional rather than triaging for them', () => {
    const guidance = assessRedFlags({ ...noRedFlags(), flashesOrNewFloaters: true });
    expect(guidance.message).toContain('prompt professional evaluation');
    expect(guidance.message).not.toMatch(/likely|probably|may be|could be/i);
  });
});

describe('combining the two branches', () => {
  it('lets the urgent branch win outright', () => {
    const routine = assessSymptomGuidance(history({ reportedWorseCount: 5 }));
    const urgent = assessRedFlags({ ...noRedFlags(), suddenVisionChange: true });
    const combined = combineGuidance(routine, urgent);

    expect(combined.level).toBe('prompt-evaluation-suggested');
    // Someone being told to seek prompt attention does not also need to hear
    // that their blink habits have been drifting.
    expect(combined.reasons).toEqual(['red-flag-reported']);
  });

  it('falls back to the routine verdict when no flag was reported', () => {
    const routine = assessSymptomGuidance(history({ reportedWorseCount: 3 }));
    const combined = combineGuidance(routine, assessRedFlags(noRedFlags()));
    expect(combined.level).toBe('routine-examination-suggested');
  });

  it('stays silent when neither branch has anything to say', () => {
    const combined = combineGuidance(
      assessSymptomGuidance(history()),
      assessRedFlags(noRedFlags()),
    );
    expect(combined.level).toBe('none');
    expect(combined.message).toBeNull();
  });
});
