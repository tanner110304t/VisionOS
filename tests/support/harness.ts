import { expect } from 'vitest';
import type { ThresholdConfig } from '@shared/contracts/ipc';
import type { PersistedState } from '@shared/types/domain';
import type { Result } from '@shared/types/result';
import { createFixedClock } from '@core/domain/clock';
import { createSequentialIdFactory } from '@core/domain/identifiers';
import { AdaptiveInterventionPolicy } from '@core/interventions/adaptiveInterventionPolicy';
import { NearWorkInterventionPolicy } from '@core/interventions/nearWorkInterventionPolicy';
import { ScriptedActivityMonitor } from '@core/sensors/mockSensors';
import { MonitoringService } from '@core/sessions/monitoringService';
import { InMemoryRepository } from '@infrastructure/persistence/inMemoryRepository';
import { RecordingNotificationAdapter, START_TIME, testThresholds } from './fixtures';

export interface Harness {
  service: MonitoringService;
  repository: InMemoryRepository;
  activity: ScriptedActivityMonitor;
  notifications: RecordingNotificationAdapter;
  clock: ReturnType<typeof createFixedClock>;
  /** Advances time and ticks second by second, as the main process does. */
  work(seconds: number): Promise<void>;
  idle(seconds: number): Promise<void>;
}

export interface HarnessOptions {
  initialState?: PersistedState;
  mockSensorsEnabled?: boolean;
  cameraFeaturesAvailable?: boolean;
  /** Lets a test isolate one rule by pushing the others out of reach. */
  thresholds?: Partial<ThresholdConfig>;
  /** Stands in for the main process's lock, sleep, and quit state. */
  captureAllowedByLifecycle?: () => boolean;
  /**
   * Which decision path to run.
   *
   * Defaults to the legacy near-work policy so the existing suites keep testing
   * the rules they were written for. `adaptive` selects what `main.ts` actually
   * constructs, and the suites that assert production delivery behaviour use it
   * explicitly — a default would hide which tests cover the shipped path.
   */
  policy?: 'legacy' | 'adaptive';
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const clock = createFixedClock(START_TIME);
  const repository = new InMemoryRepository(options.initialState);
  const activity = new ScriptedActivityMonitor(0);
  const notifications = new RecordingNotificationAdapter();

  const service = new MonitoringService({
    repository,
    clock,
    createId: createSequentialIdFactory('id'),
    activityMonitor: activity,
    policy:
      options.policy === 'adaptive'
        ? new AdaptiveInterventionPolicy()
        : new NearWorkInterventionPolicy(),
    notifications,
    thresholds: { ...testThresholds, ...options.thresholds },
    environment: {
      appVersion: '0.1.0-test',
      platform: 'test',
      isDevelopment: true,
      mockSensorsEnabled: options.mockSensorsEnabled ?? false,
      cameraFeaturesAvailable: options.cameraFeaturesAvailable ?? true,
    },
    ...(options.captureAllowedByLifecycle === undefined
      ? {}
      : { captureAllowedByLifecycle: options.captureAllowedByLifecycle }),
  });

  return {
    service,
    repository,
    activity,
    notifications,
    clock,
    async work(seconds: number) {
      for (let elapsed = 0; elapsed < seconds; elapsed += 1) {
        clock.advanceSeconds(1);
        activity.setIdleSeconds(0);
        await service.tick();
      }
    },
    async idle(seconds: number) {
      // The reported idle time grows as the idle stretch continues.
      for (let elapsed = 1; elapsed <= seconds; elapsed += 1) {
        clock.advanceSeconds(1);
        activity.setIdleSeconds(elapsed);
        await service.tick();
      }
    },
  };
}

/** Asserts a result succeeded, reporting the error message when it did not. */
export function expectOk<T>(result: Result<T>): void {
  expect(result.ok ? null : result.error).toBeNull();
}

export function expectErr<T>(result: Result<T>): string {
  if (result.ok) {
    throw new Error('Expected the operation to fail, but it succeeded.');
  }
  return result.error;
}
