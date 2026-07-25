import type { ThresholdConfig } from '@shared/contracts/ipc';
import type { NotificationAdapter, NotificationRequest, SensorStatus } from '@core/sensors';

/**
 * Deliberately small numbers so rule transitions are easy to reason about:
 * moderate at 30s, elevated at 60s, a break is 10s, idle starts at 5s.
 */
export const testThresholds: ThresholdConfig = {
  nearWorkModerateAfterSeconds: 30,
  nearWorkElevatedAfterSeconds: 60,
  meaningfulBreakSeconds: 10,
  idleThresholdSeconds: 5,
  interventionCooldownSeconds: 100,
  distanceViewingResetSeconds: 20,
};

export const START_TIME = new Date('2026-01-01T09:00:00.000Z');

export class RecordingNotificationAdapter implements NotificationAdapter {
  readonly status: SensorStatus = { availability: 'available', detail: 'test double' };
  readonly sent: NotificationRequest[] = [];

  notify(request: NotificationRequest): void {
    this.sent.push(request);
  }
}
