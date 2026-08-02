import { describe, expect, it } from 'vitest';
import { decideMediaPermission } from '@main/security/mediaPermissionPolicy';
import { createHarness, expectOk } from '../support/harness';

/**
 * Lock, sleep, and quit must stop the camera without ending the session.
 *
 * Two independent mechanisms enforce this and both are checked here: the main
 * process refuses the media permission outright, and the snapshot tells the
 * renderer to release what it already holds. Neither side is trusted alone —
 * a renderer that ignored the snapshot would still be refused, and a permission
 * already granted for a live stream would still be released.
 *
 * What this cannot prove: that Windows raises `lock-screen` and `suspend` when
 * expected, or that the camera hardware indicator goes out. Those are physical
 * observations.
 */

const trustedVideoRequest = {
  permission: 'media',
  mediaTypes: ['video' as const],
  fromTrustedSender: true,
  fromTrustedOrigin: true,
};

describe('the snapshot carries the lifecycle gate', () => {
  it('reports capture as allowed on an ordinary running machine', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expect(harness.service.buildSnapshot().captureAllowedByLifecycle).toBe(true);
  });

  it('reports capture as disallowed while locked or asleep', async () => {
    let allowed = true;
    const harness = createHarness({ captureAllowedByLifecycle: () => allowed });
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());

    allowed = false;
    expect(harness.service.buildSnapshot().captureAllowedByLifecycle).toBe(false);
  });

  it('reads the flag fresh rather than caching it at start-up', async () => {
    let allowed = false;
    const harness = createHarness({ captureAllowedByLifecycle: () => allowed });
    expectOk(await harness.service.initialize());
    expect(harness.service.buildSnapshot().captureAllowedByLifecycle).toBe(false);

    allowed = true;
    expect(harness.service.buildSnapshot().captureAllowedByLifecycle).toBe(true);
  });
});

describe('a suspended machine does not end the session', () => {
  it('keeps the session active across a lock', async () => {
    let allowed = true;
    const harness = createHarness({ captureAllowedByLifecycle: () => allowed });
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());
    await harness.work(30);

    // The screen locks. Observation stops; the work period does not.
    allowed = false;
    await harness.work(30);

    const snapshot = harness.service.buildSnapshot();
    expect(snapshot.session?.status).toBe('active');
    expect(snapshot.captureAllowedByLifecycle).toBe(false);
  });

  it('does not count suspended time as usable eye signal', async () => {
    const harness = createHarness({ captureAllowedByLifecycle: () => false });
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());

    // The renderer reports the release. A released camera observes nothing.
    expectOk(
      await harness.service.reportBlinkObservation({
        blinkDelta: 0,
        validObservationMs: 0,
        elapsedMs: 1000,
        cameraState: 'suspended',
        calibration: 'sufficient',
        completeBlinkShare: null,
      }),
    );

    const metrics = harness.service.buildSnapshot().blinkMetrics;
    expect(metrics.validObservationSeconds).toBe(0);
    expect(metrics.blinksPerMinute).toBeNull();
    expect(metrics.rateUnavailableReason).toBe('no-signal');
  });

  it('does not treat a release as proof the camera was used', async () => {
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());
    expectOk(await harness.service.reportCameraState('suspended'));

    const session = harness.service.buildSnapshot().session;
    expect(session?.cameraEnabled).toBe(false);
    expect(session?.mode).toBe('activity-only');
  });

  it('does treat a lost camera as proof it had been opened', async () => {
    // A track can only end if it existed, so the device was opened and its
    // indicator lit. Recording otherwise would understate what happened.
    const harness = createHarness();
    expectOk(await harness.service.initialize());
    expectOk(await harness.service.start());
    expectOk(await harness.service.reportCameraState('camera-lost'));

    const session = harness.service.buildSnapshot().session;
    expect(session?.cameraEnabled).toBe(true);
    expect(session?.mode).toBe('activity-and-camera');
  });
});

describe('the permission fails closed in every disallowed lifecycle state', () => {
  const context = {
    assetsAvailable: true,
    userEnabledCamera: true,
    sessionActive: true,
    lifecycleAllowsCapture: true,
  };

  it('grants only when the lifecycle allows it', () => {
    expect(decideMediaPermission(trustedVideoRequest, context)).toEqual({ allowed: true });
  });

  it('refuses while locked, asleep, or quitting', () => {
    const decision = decideMediaPermission(trustedVideoRequest, {
      ...context,
      lifecycleAllowsCapture: false,
    });
    expect(decision).toEqual({ allowed: false, reason: 'lifecycle-forbids-capture' });
  });

  it('refuses even when everything else about the request is perfect', () => {
    // The point of the check: a request that would otherwise be granted,
    // refused solely because of the machine's state.
    for (const sessionActive of [true, false]) {
      const decision = decideMediaPermission(trustedVideoRequest, {
        ...context,
        sessionActive,
        lifecycleAllowsCapture: false,
      });
      expect(decision.allowed).toBe(false);
    }
  });
});
