import type { AdaptiveContext } from '@core/interventions/interventionPolicy';
import type { ThresholdConfig } from '@shared/contracts/ipc';
import type {
  Intervention,
  PersistedSession,
  SymptomCheckIn,
  UserSettings,
} from '@shared/types/domain';
import { defaultUserSettings } from '@core/domain/settings';
import type {
  NotificationAdapter,
  NotificationDelivery,
  NotificationOutcome,
  NotificationRequest,
  SensorStatus,
} from '@core/sensors';

/**
 * Deliberately small numbers so rule transitions are easy to reason about:
 * moderate at 30s, elevated at 60s, a break is 10s, idle starts at 5s, and a
 * checkpoint is written every 10s of session time.
 */
export const testThresholds: ThresholdConfig = {
  nearWorkModerateAfterSeconds: 30,
  nearWorkElevatedAfterSeconds: 60,
  meaningfulBreakSeconds: 10,
  idleThresholdSeconds: 5,
  interventionCooldownSeconds: 100,
  distanceViewingResetSeconds: 20,
  sessionCheckpointSeconds: 10,
};

export const START_TIME = new Date('2026-01-01T09:00:00.000Z');

export class RecordingNotificationAdapter implements NotificationAdapter {
  readonly status: SensorStatus = { availability: 'available', detail: 'test double' };
  readonly sent: NotificationRequest[] = [];

  /** Lets a test make delivery fail or be unsupported. */
  nextDelivery: NotificationDelivery = 'delivered';

  /** Set to make the adapter report a precise outcome, not just a delivery. */
  nextReason: string | null = null;

  notify(request: NotificationRequest): Promise<NotificationOutcome> {
    this.sent.push(request);
    const delivery = this.nextDelivery;
    return Promise.resolve({
      delivery,
      state: delivery,
      reason: this.nextReason ?? (delivery === 'delivered' ? null : 'test double refusal'),
    });
  }
}

/**
 * A promise a test resolves by hand. Used to hold an operation open at a known
 * point so an interleaving is deterministic rather than timing-dependent.
 */
export interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

export function createDeferred<T = void>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

/* ------------------------------------------------------------- record builders */

export function makeSettings(overrides: Partial<UserSettings> = {}): UserSettings {
  return { ...defaultUserSettings, ...overrides };
}

export function makeSession(overrides: Partial<PersistedSession> = {}): PersistedSession {
  return {
    id: 'session-1',
    startedAt: '2026-01-01T09:00:00.000Z',
    endedAt: '2026-01-01T10:00:00.000Z',
    status: 'ended',
    activeDurationSeconds: 600,
    idleDurationSeconds: 60,
    meaningfulBreakCount: 1,
    cameraEnabled: false,
    mode: 'activity-only',
    closureReason: 'user-ended',
    continuousNearWorkSeconds: 120,
    longestContinuousNearWorkSeconds: 300,
    currentIdleRunSeconds: 0,
    breakCreditedForCurrentIdleRun: false,
    checkpointedAt: '2026-01-01T10:00:00.000Z',
    blinkCount: 0,
    validObservationSeconds: 0,
    ...overrides,
  };
}

export function makeIntervention(overrides: Partial<Intervention> = {}): Intervention {
  return {
    id: 'intervention-1',
    sessionId: 'session-1',
    type: 'distance-viewing-reset',
    reason: 'test',
    trigger: 'continuous-near-work',
    suggestedDurationSeconds: 20,
    deliveredAt: '2026-01-01T09:30:00.000Z',
    respondedAt: null,
    origin: 'automatic',
    perceivedRelief: null,
    wasDisruptive: null,
    response: 'pending',
    notificationStatus: 'not-attempted',
    snoozedUntil: null,
    postInterventionRating: null,
    ...overrides,
  };
}

export function makeCheckIn(overrides: Partial<SymptomCheckIn> = {}): SymptomCheckIn {
  return {
    id: 'check-in-1',
    recordedAt: '2026-01-01T09:30:00.000Z',
    sessionId: 'session-1',
    overallDiscomfort: 5,
    dryness: 4,
    temporaryBlur: 1,
    focusingDifficulty: 2,
    headache: 0,
    optionalNotes: null,
    kind: 'ad-hoc',
    ...overrides,
  };
}

/**
 * A neutral adaptive context: nothing suppressing, nothing accumulated.
 *
 * Tests that care about a specific interruption rule override the one field
 * they are exercising, so a default that quietly suppressed everything would
 * make every other test pass for the wrong reason.
 */
export function makeAdaptiveContext(overrides: Partial<AdaptiveContext> = {}): AdaptiveContext {
  return {
    calibration: 'sufficient',
    completeBlinkShare: null,
    personalCompleteBlinkShare: null,
    recentReportedDiscomfort: null,
    interventionsInLastHour: 0,
    consecutiveDismissals: 0,
    unresolvedRecommendations: 0,
    localMinuteOfDay: 14 * 60,
    focusModeActive: false,
    secondsSinceRecoveryCompleted: null,
    ...overrides,
  };
}
