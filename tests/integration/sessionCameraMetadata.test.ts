import { beforeEach, describe, expect, it } from 'vitest';
import type { CameraState } from '@shared/contracts/ipc';
import { createHarness, expectOk, type Harness } from '../support/harness';

/**
 * The invariant under test: a stored session must never claim it never used the
 * camera while also carrying blink observations that could only have come from
 * the camera. Before this, `cameraEnabled` and `mode` were set once at session
 * start and never updated, so every camera session lied about itself.
 */

let harness: Harness;

beforeEach(async () => {
  harness = createHarness();
  expectOk(await harness.service.initialize());
});

async function report(
  state: CameraState,
  options: { blinks?: number; validMs?: number } = {},
): Promise<void> {
  expectOk(
    await harness.service.reportBlinkObservation({
      blinkDelta: options.blinks ?? 0,
      validObservationMs: options.validMs ?? 0,
      elapsedMs: 1000,
      cameraState: state,
      calibration: 'sufficient',
      completeBlinkShare: null,
    }),
  );
}

describe('a session starts having proven nothing', () => {
  it('begins as activity-only', async () => {
    expectOk(await harness.service.start());
    const session = harness.service.buildSnapshot().session;
    expect(session?.cameraEnabled).toBe(false);
    expect(session?.mode).toBe('activity-only');
  });

  it('stays activity-only through a session that never uses the camera', async () => {
    expectOk(await harness.service.start());
    await harness.work(30);
    expectOk(await harness.service.end());

    const stored = harness.repository.peek().sessions[0];
    expect(stored?.cameraEnabled).toBe(false);
    expect(stored?.mode).toBe('activity-only');
    expect(stored?.blinkCount).toBe(0);
  });
});

describe('proven capture updates both fields together', () => {
  it('marks camera use once the pipeline reports tracking', async () => {
    expectOk(await harness.service.start());
    expectOk(await harness.service.reportCameraState('tracking'));

    const session = harness.service.buildSnapshot().session;
    expect(session?.cameraEnabled).toBe(true);
    expect(session?.mode).toBe('activity-and-camera');
  });

  it('marks camera use on no-face, because capture is still running', async () => {
    expectOk(await harness.service.start());
    expectOk(await harness.service.reportCameraState('no-face'));
    expect(harness.service.buildSnapshot().session?.cameraEnabled).toBe(true);
  });

  it('marks camera use on poor-signal for the same reason', async () => {
    expectOk(await harness.service.start());
    expectOk(await harness.service.reportCameraState('poor-signal'));
    expect(harness.service.buildSnapshot().session?.cameraEnabled).toBe(true);
  });

  it('persists the corrected metadata with the session', async () => {
    expectOk(await harness.service.start());
    expectOk(await harness.service.reportCameraState('tracking'));
    await report('tracking', { blinks: 3, validMs: 1000 });
    expectOk(await harness.service.end());

    const stored = harness.repository.peek().sessions[0];
    expect(stored?.cameraEnabled).toBe(true);
    expect(stored?.mode).toBe('activity-and-camera');
    expect(stored?.blinkCount).toBe(3);
  });
});

describe('an attempt that never captured proves nothing', () => {
  const failures: CameraState[] = [
    'starting',
    'permission-denied',
    'no-camera',
    'camera-busy',
    'model-unavailable',
    'initialisation-failed',
    'disabled',
  ];

  for (const state of failures) {
    it(`does not mark camera use for "${state}"`, async () => {
      expectOk(await harness.service.start());
      expectOk(await harness.service.reportCameraState(state));

      const session = harness.service.buildSnapshot().session;
      expect(session?.cameraEnabled).toBe(false);
      expect(session?.mode).toBe('activity-only');
    });
  }

  it('does not mark camera use merely because the preference is on', async () => {
    expectOk(await harness.service.updateSettings({ cameraFeaturesEnabled: true }));
    expectOk(await harness.service.start());
    await harness.work(10);

    // Preference on, nothing captured: history must still say activity-only.
    expect(harness.service.buildSnapshot().session?.cameraEnabled).toBe(false);
  });
});

describe('the transition is monotonic and idempotent', () => {
  it('does not change anything when applied repeatedly', async () => {
    expectOk(await harness.service.start());
    expectOk(await harness.service.reportCameraState('tracking'));
    const first = harness.service.buildSnapshot().session;

    expectOk(await harness.service.reportCameraState('tracking'));
    expectOk(await harness.service.reportCameraState('no-face'));
    const second = harness.service.buildSnapshot().session;

    expect(second?.cameraEnabled).toBe(first?.cameraEnabled);
    expect(second?.mode).toBe(first?.mode);
  });

  it('does not erase historical use when the camera is turned off later', async () => {
    expectOk(await harness.service.start());
    expectOk(await harness.service.reportCameraState('tracking'));
    expectOk(await harness.service.reportCameraState('disabled'));

    // History is a fact about what happened, not a mirror of the preference.
    const session = harness.service.buildSnapshot().session;
    expect(session?.cameraEnabled).toBe(true);
    expect(session?.mode).toBe('activity-and-camera');
  });

  it('does not erase historical use when the preference is switched off', async () => {
    expectOk(await harness.service.start());
    expectOk(await harness.service.reportCameraState('tracking'));
    expectOk(await harness.service.updateSettings({ cameraFeaturesEnabled: false }));

    expect(harness.service.buildSnapshot().session?.cameraEnabled).toBe(true);
  });
});

describe('aggregates can never outrun the metadata', () => {
  it('marks camera use from an observation even if no state message arrived', async () => {
    expectOk(await harness.service.start());
    // A valid observation is itself proof that frames were processed, whatever
    // order the messages happened to arrive in.
    await report('tracking', { blinks: 2, validMs: 1000 });

    const session = harness.service.buildSnapshot().session;
    expect(session?.cameraEnabled).toBe(true);
    expect(session?.mode).toBe('activity-and-camera');
  });

  it('never stores positive blink counts against an activity-only session', async () => {
    expectOk(await harness.service.start());
    await report('tracking', { blinks: 5, validMs: 1000 });
    await harness.work(15);
    expectOk(await harness.service.end());

    const stored = harness.repository.peek().sessions[0];
    const contradiction =
      (stored?.blinkCount ?? 0) > 0 &&
      (stored?.cameraEnabled === false || stored?.mode === 'activity-only');
    expect(contradiction).toBe(false);
  });

  it('never stores positive observation time against an activity-only session', async () => {
    expectOk(await harness.service.start());
    await report('tracking', { blinks: 0, validMs: 1000 });
    await harness.work(15);
    expectOk(await harness.service.end());

    const stored = harness.repository.peek().sessions[0];
    const contradiction =
      (stored?.validObservationSeconds ?? 0) > 0 && stored?.mode === 'activity-only';
    expect(contradiction).toBe(false);
  });
});

describe('sessions that are not running cannot be marked', () => {
  it('ignores camera state when no session exists', async () => {
    expectOk(await harness.service.reportCameraState('tracking'));
    expect(harness.service.buildSnapshot().session).toBeNull();
  });

  it('does not mark a paused session', async () => {
    expectOk(await harness.service.start());
    expectOk(await harness.service.pause());
    expectOk(await harness.service.reportCameraState('tracking'));

    expect(harness.service.buildSnapshot().session?.cameraEnabled).toBe(false);
  });

  it('leaves an ended session untouched', async () => {
    expectOk(await harness.service.start());
    expectOk(await harness.service.end());
    expectOk(await harness.service.reportCameraState('tracking'));

    expect(harness.repository.peek().sessions[0]?.cameraEnabled).toBe(false);
  });
});
