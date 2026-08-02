import type {
  AppSnapshot,
  IpcResult,
  NavigationTarget,
  PilotExportOutcome,
  VisionWorkloadApi,
} from '@shared/contracts/ipc';
import type { InterventionResponseInput, UserSettings } from '@shared/types/domain';

/**
 * A hand-written stand-in for the preload bridge.
 *
 * Settings are spelled out here rather than imported from `@core`, because the
 * renderer's type project deliberately reaches into core for only two pure-data
 * modules. Duplicating a handful of defaults is cheaper than widening that
 * boundary for a test.
 */
export function makeSettings(overrides: Partial<UserSettings> = {}): UserSettings {
  return {
    monitoringEnabled: true,
    cameraFeaturesEnabled: false,
    launchAtStartup: false,
    notificationsEnabled: true,
    interventionMode: 'passive',
    interventionIntensity: 'standard',
    preferredWorkingDistance: 'typical',
    dataRetentionPreference: 'keep-until-deleted',
    onboardingCompletedAt: '2026-01-01T09:00:00.000Z',
    closeToTrayNoticeShown: true,
    quietHoursEnabled: false,
    quietHoursStartMinute: 21 * 60,
    quietHoursEndMinute: 8 * 60,
    maximumInterventionsPerHour: 2,
    pilotParticipantCode: null,
    dailyScreenExposureBand: null,
    outcomePromptsEnabled: true,
    ...overrides,
  };
}

export function makeSnapshot(overrides: Partial<AppSnapshot> = {}): AppSnapshot {
  const unavailable = (category: 'blink' | 'near-work' | 'ergonomic') => ({
    category,
    state: 'unavailable' as const,
    confidence: null,
    explanation: 'Not available in this version.',
    contributingSignals: [],
    isSimulated: false,
    updatedAt: '2026-01-01T09:00:00.000Z',
  });

  return {
    appVersion: '0.1.0-test',
    platform: 'test',
    isDevelopment: false,
    mockSensorsEnabled: false,
    cameraFeaturesAvailable: false,
    cameraState: 'disabled',
    captureAllowedByLifecycle: true,
    blinkMetrics: {
      sessionBlinkCount: 0,
      blinksPerMinute: null,
      rateUnavailableReason: 'no-signal',
      validObservationSeconds: 0,
      secondsSinceLastBlink: null,
      windowSeconds: 60,
      stale: true,
      noBlinksDespiteSignal: false,
    },
    thresholds: {
      nearWorkModerateAfterSeconds: 1200,
      nearWorkElevatedAfterSeconds: 2400,
      meaningfulBreakSeconds: 120,
      idleThresholdSeconds: 60,
      interventionCooldownSeconds: 600,
      distanceViewingResetSeconds: 20,
      sessionCheckpointSeconds: 30,
    },
    settings: makeSettings(),
    session: null,
    currentSessionElapsedSeconds: 0,
    loads: {
      blink: unavailable('blink'),
      nearWork: unavailable('near-work'),
      ergonomic: unavailable('ergonomic'),
    },
    pendingIntervention: null,
    recentInterventions: [],
    recentCheckIns: [],
    insights: {
      windowDays: 14,
      days: [],
      automatic: {
        delivered: 0,
        completed: 0,
        dismissed: 0,
        helpful: 0,
        rated: 0,
        badlyTimed: 0,
        timingRated: 0,
      },
      rescue: {
        delivered: 0,
        completed: 0,
        dismissed: 0,
        helpful: 0,
        rated: 0,
        badlyTimed: 0,
        timingRated: 0,
      },
      helpfulRecoveryYield: null,
      yieldUnavailableReason: 'insufficient-prompts',
      totalWorkingMinutes: 0,
      longestStretchMinutes: 0,
      checkInCount: 0,
      averageOverallDiscomfort: null,
      hasAnyRecords: false,
    },
    lastSessionSummary: null,
    storageError: null,
    storageWarning: null,
    generatedAt: '2026-01-01T09:00:00.000Z',
    ...overrides,
  };
}

export interface FakeApi extends VisionWorkloadApi {
  /** Calls received, so a test can prove an action fired exactly once. */
  readonly calls: string[];
  /**
   * Payloads passed to `respondToIntervention`, in order.
   *
   * Recorded here rather than through a spy so a test can assert what was sent
   * without detaching a method from its object, which is both a lint error and
   * a genuinely fragile way to observe a bridge.
   */
  readonly respondPayloads: InterventionResponseInput[];
  /** Replaces what the next `deleteAllData` resolves with. */
  setDeleteResult(result: IpcResult<AppSnapshot>): void;
  /** Replaces what the next `updateSettings` resolves with. */
  setUpdateSettingsResult(result: IpcResult<AppSnapshot>): void;
  /** Replaces what the next `sendTestNotification` resolves with. */
  setTestNotificationResult(result: IpcResult<AppSnapshot>): void;
  /** Replaces what the next `exportPilotData` resolves with. */
  setExportResult(result: IpcResult<PilotExportOutcome>): void;
  /**
   * Holds every mutating call open until the returned function is invoked, so a
   * test can inspect the pending state deterministically rather than by timing.
   */
  holdMutations(): () => void;
  pushSnapshot(snapshot: AppSnapshot): void;
}

export function createFakeApi(initial: AppSnapshot): FakeApi {
  const calls: string[] = [];
  const respondPayloads: InterventionResponseInput[] = [];
  let current = initial;
  let deleteResult: IpcResult<AppSnapshot> = { ok: true, value: makeSnapshot() };
  let updateResult: IpcResult<AppSnapshot> | null = null;
  let testNotificationResult: IpcResult<AppSnapshot> | null = null;
  let exportResult: IpcResult<PilotExportOutcome> = { ok: true, value: { status: 'cancelled' } };
  let gate: Promise<void> | null = null;
  let releaseGate: (() => void) | null = null;

  const snapshotListeners = new Set<(snapshot: AppSnapshot) => void>();

  const awaitGate = async (): Promise<void> => {
    if (gate !== null) {
      await gate;
    }
  };

  const record = async <T>(name: string, result: T): Promise<T> => {
    calls.push(name);
    await awaitGate();
    return result;
  };

  const unchanged = (): IpcResult<AppSnapshot> => ({ ok: true, value: current });

  return {
    calls,
    respondPayloads,

    setDeleteResult(result) {
      deleteResult = result;
    },
    setUpdateSettingsResult(result) {
      updateResult = result;
    },
    setTestNotificationResult(result) {
      testNotificationResult = result;
    },
    setExportResult(result) {
      exportResult = result;
    },
    holdMutations() {
      gate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
      return () => {
        releaseGate?.();
        gate = null;
        releaseGate = null;
      };
    },
    pushSnapshot(snapshot) {
      current = snapshot;
      for (const listener of snapshotListeners) {
        listener(snapshot);
      }
    },

    getSnapshot: () => Promise.resolve({ ok: true, value: current }),
    completeOnboarding: () => record('completeOnboarding', unchanged()),
    startSession: () => record('startSession', unchanged()),
    pauseSession: () => record('pauseSession', unchanged()),
    resumeSession: () => record('resumeSession', unchanged()),
    endSession: () => record('endSession', unchanged()),
    updateSettings: async () => {
      calls.push('updateSettings');
      await awaitGate();
      const result = updateResult ?? unchanged();
      if (result.ok) {
        current = result.value;
      }
      return result;
    },
    submitCheckIn: () => record('submitCheckIn', unchanged()),
    respondToIntervention: (input) => {
      respondPayloads.push(input);
      return record('respondToIntervention', unchanged());
    },
    deleteAllData: async () => {
      calls.push('deleteAllData');
      await awaitGate();
      if (deleteResult.ok) {
        current = deleteResult.value;
      }
      return deleteResult;
    },

    onSnapshotChanged: (listener) => {
      snapshotListeners.add(listener);
      return () => snapshotListeners.delete(listener);
    },
    onNavigateRequested: (_listener: (target: NavigationTarget) => void) => () => undefined,
    onInterventionFocusRequested: (_listener: (interventionId: string) => void) => () => undefined,

    reportBlinkObservation: () => record('reportBlinkObservation', unchanged()),
    reportCameraState: () => record('reportCameraState', unchanged()),
    requestRescue: () => record('requestRescue', unchanged()),
    sendTestNotification: async () => {
      calls.push('sendTestNotification');
      await awaitGate();
      return testNotificationResult ?? unchanged();
    },
    exportPilotData: async () => {
      calls.push('exportPilotData');
      await awaitGate();
      return exportResult;
    },
  };
}
