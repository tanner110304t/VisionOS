import type {
  AppSnapshot,
  BlinkMetrics,
  CameraState,
  ThresholdConfig,
} from '@shared/contracts/ipc';
import type {
  Intervention,
  InterventionResponseInput,
  MonitoringSession,
  PersistedSession,
  PersistedState,
  SessionClosureReason,
  SessionSummary,
  SymptomCheckIn,
  SymptomCheckInInput,
  UserSettings,
  UserSettingsUpdate,
} from '@shared/types/domain';
import { err, ok, type Result } from '@shared/types/result';
import {
  interventionResponseInputSchema,
  symptomCheckInInputSchema,
  userSettingsUpdateSchema,
} from '@shared/validation/domain.schemas';
import { parseWith } from '@shared/validation/parse';
import { SerialQueue } from '@core/concurrency/serialQueue';
import { toIsoTimestamp, type Clock } from '@core/domain/clock';
import type { IdFactory } from '@core/domain/identifiers';
import type { LocalRepository } from '@core/domain/repository';
import { defaultUserSettings } from '@core/domain/settings';
import { definitionFor } from '@core/interventions/catalog';
import type { InterventionPolicy } from '@core/interventions/interventionPolicy';
import { applyRetention } from '@core/privacy/retention';
import { evaluateLoads } from '@core/scoring';
import type { ActivityMonitor, NotificationAdapter } from '@core/sensors';
import {
  applyBlinkObservation,
  applyTick,
  endSession,
  isOpenSession,
  pauseSession,
  reconcileInterruptedSession,
  resumeSession,
  startSession,
  toPersistedSession,
  totalTrackedSeconds,
  type SessionRuntimeState,
} from '@core/sessions/sessionState';
import {
  createBlinkMetricsState,
  defaultBlinkMetricsConfig,
  recordObservation,
  summariseBlinkMetrics,
  type BlinkMetricsState,
  type SignalState,
} from '@core/vision/blinkMetrics';
import { blinkObservationInputSchema, cameraStateSchema } from '@shared/validation/ipc.schemas';

const RECENT_RECORD_LIMIT = 20;

/** How long a snoozed suggestion stays out of the way. */
const SNOOZE_SECONDS = 5 * 60;

/**
 * Collapses the camera pipeline's state into the smaller vocabulary the metrics
 * layer reasons about. Every state that is not actively tracking a face counts
 * as no usable signal, which is what keeps absence out of the denominator.
 */
function toSignalState(camera: CameraState): SignalState {
  switch (camera) {
    case 'tracking':
      return 'tracking';
    case 'no-face':
      return 'no-face';
    case 'poor-signal':
      return 'poor-signal';
    case 'starting':
      return 'starting';
    case 'disabled':
    case 'permission-denied':
    case 'no-camera':
    case 'camera-busy':
    case 'model-unavailable':
    case 'initialisation-failed':
      return 'camera-off';
  }
}

/**
 * `Partial<T>` under `exactOptionalPropertyTypes` forbids an explicit
 * `undefined`, which is exactly what a decoded partial payload contains.
 */
type SuppliedFields<T> = { [K in keyof T]?: T[K] | undefined };

/**
 * Applies only the fields the caller actually supplied. A partial update leaves
 * absent keys as `undefined`, and spreading those straight over the current
 * settings would erase them.
 */
function mergeDefined<T extends object>(base: T, update: SuppliedFields<T>): T {
  const result = { ...base };
  for (const key of Object.keys(update) as (keyof T)[]) {
    const value = update[key];
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

/** Drops the persistence-only counters so the renderer sees the domain shape. */
function toMonitoringSession(session: PersistedSession): MonitoringSession {
  const {
    continuousNearWorkSeconds: _continuous,
    longestContinuousNearWorkSeconds: _longest,
    currentIdleRunSeconds: _idleRun,
    breakCreditedForCurrentIdleRun: _credited,
    checkpointedAt: _checkpointedAt,
    ...domain
  } = session;
  return domain;
}

function closureSortKey(session: PersistedSession): string {
  return session.endedAt ?? session.startedAt;
}

export interface MonitoringEnvironment {
  appVersion: string;
  platform: string;
  isDevelopment: boolean;
  mockSensorsEnabled: boolean;
  /** True when the local model and WASM assets are actually present. */
  cameraFeaturesAvailable: boolean;
}

export interface MonitoringServiceDependencies {
  repository: LocalRepository;
  clock: Clock;
  createId: IdFactory;
  activityMonitor: ActivityMonitor;
  policy: InterventionPolicy;
  notifications: NotificationAdapter;
  thresholds: ThresholdConfig;
  environment: MonitoringEnvironment;
  /** Called whenever the snapshot changes, so the main process can push it. */
  onChange?: (snapshot: AppSnapshot) => void;
  /** Called when a suggestion has just been created, for tray/notification use. */
  onInterventionDelivered?: (intervention: Intervention) => void;
}

/**
 * Owns all monitoring state and every rule application. It runs in the main
 * process so that a session survives window closes and — critically — stops
 * when the application quits.
 *
 * Two invariants hold across this class:
 *
 * 1. **One writer.** Every mutating method runs through `queue`, whichever
 *    entry point called it (interval tick, IPC, tray). Public methods enqueue;
 *    the `*Internal` methods they delegate to never re-enqueue, so a command
 *    that needs another command's behaviour calls the internal form directly
 *    and cannot deadlock against itself.
 *
 * 2. **Persist before commit.** Each operation validates, stages the next
 *    document, awaits the write, and only then commits to memory in one
 *    synchronous block. A failed write therefore leaves memory, disk, and the
 *    snapshot on the previous consistent state, and `buildSnapshot` — being
 *    synchronous — can never observe a half-applied change.
 */
export class MonitoringService {
  private readonly queue = new SerialQueue();

  private settings: UserSettings = { ...defaultUserSettings };
  private sessions: PersistedSession[] = [];
  private interventions: Intervention[] = [];
  private checkIns: SymptomCheckIn[] = [];

  private runtime: SessionRuntimeState | null = null;
  private pendingIntervention: Intervention | null = null;
  private lastTickAt: Date | null = null;
  private lastCheckpointAt: Date | null = null;
  private lastDeliveredAt: string | null = null;

  /** Live camera pipeline state, reported by the renderer. Never persisted. */
  private cameraState: CameraState = 'disabled';
  /** Rolling blink window. Rebuilt per session; only aggregates are persisted. */
  private blinkMetrics: BlinkMetricsState = createBlinkMetricsState();

  /** Set when stored data is unreadable. Blocks writes until data is deleted. */
  private storageError: string | null = null;
  /** Set when a background write failed while the session kept running. */
  private storageWarning: string | null = null;
  private initialized = false;

  constructor(private readonly deps: MonitoringServiceDependencies) {}

  /* ---------------------------------------------------------- public API */

  initialize(): Promise<Result<void>> {
    return this.queue.run(() => this.initializeInternal());
  }

  completeOnboarding(): Promise<Result<AppSnapshot>> {
    return this.queue.run(() => this.completeOnboardingInternal());
  }

  markCloseToTrayNoticeShown(): Promise<Result<AppSnapshot>> {
    return this.queue.run(() => this.markCloseToTrayNoticeShownInternal());
  }

  start(): Promise<Result<AppSnapshot>> {
    return this.queue.run(() => this.startInternal());
  }

  pause(): Promise<Result<AppSnapshot>> {
    return this.queue.run(() => this.pauseInternal());
  }

  resume(): Promise<Result<AppSnapshot>> {
    return this.queue.run(() => this.resumeInternal());
  }

  end(): Promise<Result<AppSnapshot>> {
    return this.queue.run(() => this.endInternal('user-ended'));
  }

  updateSettings(update: unknown): Promise<Result<AppSnapshot>> {
    return this.queue.run(() => this.updateSettingsInternal(update));
  }

  submitCheckIn(input: unknown): Promise<Result<AppSnapshot>> {
    return this.queue.run(() => this.submitCheckInInternal(input));
  }

  respondToIntervention(input: unknown): Promise<Result<AppSnapshot>> {
    return this.queue.run(() => this.respondToInterventionInternal(input));
  }

  deleteAllData(): Promise<Result<AppSnapshot>> {
    return this.queue.run(() => this.deleteAllDataInternal());
  }

  /**
   * Accepts an aggregate blink observation from the renderer's camera
   * pipeline. Only counts and durations arrive here — the contract has no field
   * that could carry an image or a landmark, and the payload is validated
   * before it reaches any state.
   */
  reportBlinkObservation(input: unknown): Promise<Result<AppSnapshot>> {
    return this.queue.run(() => this.reportBlinkObservationInternal(input));
  }

  reportCameraState(state: unknown): Promise<Result<AppSnapshot>> {
    return this.queue.run(() => this.reportCameraStateInternal(state));
  }

  /** Sends a notification the user asked for, to prove delivery works. */
  sendTestNotification(): Promise<Result<AppSnapshot>> {
    return this.queue.run(() => this.sendTestNotificationInternal());
  }

  shutdown(): Promise<Result<void>> {
    return this.queue.run(() => this.shutdownInternal());
  }

  /**
   * Advances the session. Redundant ticks are coalesced rather than queued, so
   * a slow write cannot build a backlog that later replays against stale
   * timing. A skipped tick returns the current snapshot unchanged.
   */
  tick(): Promise<Result<AppSnapshot>> {
    return this.queue.runCoalescedTick(
      () => this.tickInternal(),
      () => ok(this.buildSnapshot()),
    );
  }

  /** Resolves once every queued operation has finished. */
  settled(): Promise<void> {
    return this.queue.drain();
  }

  getSettings(): UserSettings {
    return { ...this.settings };
  }

  hasActiveSession(): boolean {
    return this.runtime !== null && isOpenSession(this.runtime.session);
  }

  isMonitoringActive(): boolean {
    return this.runtime?.session.status === 'active';
  }

  isStorageBlocked(): boolean {
    return this.storageError !== null;
  }

  /* -------------------------------------------------------- initialisation */

  private async initializeInternal(): Promise<Result<void>> {
    if (this.initialized) {
      return ok(undefined);
    }
    this.initialized = true;

    const loaded = await this.deps.repository.load();
    if (!loaded.ok) {
      // Starting with silently empty state would hide real data loss and the
      // next write would overwrite whatever is still there, so writes are
      // blocked until the user chooses to delete the unreadable data.
      this.storageError = loaded.error;
      return err(loaded.error);
    }

    const now = this.deps.clock.now();

    // A session still marked open was running when the application stopped
    // without an orderly shutdown. It is closed at its own last checkpoint.
    const reconciledSessions = loaded.value.state.sessions.map(reconcileInterruptedSession);
    const reconciledCount = reconciledSessions.filter(
      (session, index) => session !== loaded.value.state.sessions[index],
    ).length;

    const retained = applyRetention(
      { ...loaded.value.state, sessions: reconciledSessions },
      loaded.value.state.settings.dataRetentionPreference,
      now,
    );

    if (reconciledCount > 0 || retained.changed) {
      const saved = await this.deps.repository.save(retained.state);
      if (!saved.ok) {
        this.storageError = saved.error;
        return err(saved.error);
      }
    }

    this.commit(retained.state);
    // Observation never restarts by itself. A recovered session is history.
    this.runtime = null;
    this.pendingIntervention = null;
    return ok(undefined);
  }

  /* ------------------------------------------------------------- commands */

  private async completeOnboardingInternal(): Promise<Result<AppSnapshot>> {
    const writable = this.writableGuard();
    if (!writable.ok) {
      return err(writable.error);
    }
    if (this.settings.onboardingCompletedAt !== null) {
      return ok(this.buildSnapshot());
    }
    return this.persistAndCommit({
      settings: {
        ...this.settings,
        onboardingCompletedAt: toIsoTimestamp(this.deps.clock.now()),
      },
    });
  }

  private async markCloseToTrayNoticeShownInternal(): Promise<Result<AppSnapshot>> {
    const writable = this.writableGuard();
    if (!writable.ok) {
      return err(writable.error);
    }
    if (this.settings.closeToTrayNoticeShown) {
      return ok(this.buildSnapshot());
    }
    return this.persistAndCommit({
      settings: { ...this.settings, closeToTrayNoticeShown: true },
    });
  }

  private async startInternal(): Promise<Result<AppSnapshot>> {
    const writable = this.writableGuard();
    if (!writable.ok) {
      return err(writable.error);
    }
    if (!this.settings.monitoringEnabled) {
      return err('Monitoring is turned off in Settings.');
    }
    if (this.hasActiveSession()) {
      return err('A session is already running.');
    }

    const now = this.deps.clock.now();
    const runtime = startSession({ id: this.deps.createId(), startedAt: now });

    const persisted = await this.persistAndCommit({
      sessions: this.withSession(this.sessions, toPersistedSession(runtime, now)),
    });
    if (!persisted.ok) {
      return persisted;
    }

    this.runtime = runtime;
    this.lastTickAt = now;
    this.lastCheckpointAt = now;
    this.lastDeliveredAt = null;
    this.pendingIntervention = null;
    // Blink figures are per-session; carrying the previous session's window
    // forward would attribute its blinks to this one.
    this.blinkMetrics = createBlinkMetricsState();
    return ok(this.emit());
  }

  private async pauseInternal(): Promise<Result<AppSnapshot>> {
    const writable = this.writableGuard();
    if (!writable.ok) {
      return err(writable.error);
    }
    if (this.runtime === null) {
      return err('There is no session to pause.');
    }
    const paused = pauseSession(this.runtime);
    if (!paused.ok) {
      return err(paused.error);
    }
    return this.commitRuntimeTransition(paused.value);
  }

  private async resumeInternal(): Promise<Result<AppSnapshot>> {
    const writable = this.writableGuard();
    if (!writable.ok) {
      return err(writable.error);
    }
    if (this.runtime === null) {
      return err('There is no session to resume.');
    }
    const resumed = resumeSession(this.runtime);
    if (!resumed.ok) {
      return err(resumed.error);
    }
    const committed = await this.commitRuntimeTransition(resumed.value);
    if (committed.ok) {
      // Elapsed time while paused must not land in the first tick after resume.
      this.lastTickAt = this.deps.clock.now();
    }
    return committed;
  }

  /** A pause or resume: persist the checkpoint first, then adopt the runtime. */
  private async commitRuntimeTransition(next: SessionRuntimeState): Promise<Result<AppSnapshot>> {
    const now = this.deps.clock.now();
    const persisted = await this.persistAndCommit({
      sessions: this.withSession(this.sessions, toPersistedSession(next, now)),
    });
    if (!persisted.ok) {
      return persisted;
    }
    this.runtime = next;
    this.lastCheckpointAt = now;
    return ok(this.emit());
  }

  private async endInternal(reason: SessionClosureReason): Promise<Result<AppSnapshot>> {
    const writable = this.writableGuard();
    if (!writable.ok) {
      return err(writable.error);
    }
    if (this.runtime === null) {
      return err('There is no session to end.');
    }

    const now = this.deps.clock.now();
    const ended = endSession(this.runtime, now, reason);
    if (!ended.ok) {
      return err(ended.error);
    }

    // A suggestion still on screen when the session ends was never answered.
    const stale = this.pendingIntervention;
    const interventions =
      stale === null
        ? this.interventions
        : this.interventions.map((item) =>
            item.id === stale.id
              ? { ...item, response: 'expired' as const, respondedAt: toIsoTimestamp(now) }
              : item,
          );

    const persisted = await this.persistAndCommit({
      sessions: this.withSession(this.sessions, toPersistedSession(ended.value, now)),
      interventions,
    });
    if (!persisted.ok) {
      return persisted;
    }

    this.runtime = null;
    this.pendingIntervention = null;
    this.lastTickAt = null;
    this.lastCheckpointAt = null;
    this.blinkMetrics = createBlinkMetricsState();
    return ok(this.emit());
  }

  private async updateSettingsInternal(update: unknown): Promise<Result<AppSnapshot>> {
    const writable = this.writableGuard();
    if (!writable.ok) {
      return err(writable.error);
    }
    const parsed = parseWith(userSettingsUpdateSchema, update);
    if (!parsed.ok) {
      return err(parsed.error);
    }
    const requested: UserSettingsUpdate = parsed.value;
    const nextSettings: UserSettings = mergeDefined(this.settings, requested);

    // Turning monitoring off must actually stop monitoring, not just relabel
    // it. The session is closed first so the settings write and the closed
    // session record land in the same document.
    const mustStop = !nextSettings.monitoringEnabled && this.hasActiveSession();
    if (mustStop && this.runtime !== null) {
      const now = this.deps.clock.now();
      const ended = endSession(this.runtime, now, 'monitoring-disabled');
      if (!ended.ok) {
        return err(ended.error);
      }
      const persisted = await this.persistAndCommit({
        settings: nextSettings,
        sessions: this.withSession(this.sessions, toPersistedSession(ended.value, now)),
      });
      if (!persisted.ok) {
        return persisted;
      }
      this.runtime = null;
      this.pendingIntervention = null;
      this.lastTickAt = null;
      this.lastCheckpointAt = null;
      return ok(this.emit());
    }

    // A retention change takes effect immediately, not at the next shutdown.
    const persisted = await this.persistAndCommit({ settings: nextSettings });
    if (!persisted.ok) {
      return persisted;
    }
    return ok(this.emit());
  }

  private async submitCheckInInternal(input: unknown): Promise<Result<AppSnapshot>> {
    const writable = this.writableGuard();
    if (!writable.ok) {
      return err(writable.error);
    }
    const parsed = parseWith(symptomCheckInInputSchema, input);
    if (!parsed.ok) {
      return err(parsed.error);
    }
    const values: SymptomCheckInInput = parsed.value;

    const checkIn: SymptomCheckIn = {
      ...values,
      id: this.deps.createId(),
      recordedAt: toIsoTimestamp(this.deps.clock.now()),
      sessionId: this.runtime?.session.id ?? null,
    };

    const persisted = await this.persistAndCommit({ checkIns: [...this.checkIns, checkIn] });
    if (!persisted.ok) {
      return persisted;
    }
    return ok(this.emit());
  }

  private async respondToInterventionInternal(input: unknown): Promise<Result<AppSnapshot>> {
    const writable = this.writableGuard();
    if (!writable.ok) {
      return err(writable.error);
    }
    const parsed = parseWith(interventionResponseInputSchema, input);
    if (!parsed.ok) {
      return err(parsed.error);
    }
    const request: InterventionResponseInput = parsed.value;

    const target = this.interventions.find((item) => item.id === request.interventionId);
    if (target === undefined) {
      return err('That suggestion is no longer available.');
    }
    if (target.response !== 'pending') {
      return err('That suggestion has already been answered.');
    }

    const now = this.deps.clock.now();
    // Snoozing sets a time to come back, which is what makes it different from
    // dismissing: the suggestion is deferred, not refused.
    const snoozedUntil =
      request.response === 'snoozed'
        ? toIsoTimestamp(new Date(now.getTime() + SNOOZE_SECONDS * 1000))
        : null;

    const updated: Intervention = {
      ...target,
      response: request.response,
      respondedAt: toIsoTimestamp(now),
      snoozedUntil,
      postInterventionRating: request.postInterventionRating,
    };
    const interventions = this.interventions.map((item) =>
      item.id === updated.id ? updated : item,
    );

    // Completing a distance-viewing reset is the user telling us they took the
    // break, so the near-work counter restarts. Dismissing changes nothing.
    let nextRuntime: SessionRuntimeState | null = null;
    if (request.response === 'completed' && this.runtime !== null) {
      nextRuntime = {
        ...this.runtime,
        continuousNearWorkSeconds: 0,
        session: {
          ...this.runtime.session,
          meaningfulBreakCount: this.runtime.session.meaningfulBreakCount + 1,
        },
      };
    }

    const staged =
      nextRuntime === null
        ? { interventions }
        : {
            interventions,
            sessions: this.withSession(this.sessions, toPersistedSession(nextRuntime, now)),
          };

    const persisted = await this.persistAndCommit(staged);
    if (!persisted.ok) {
      return persisted;
    }

    if (nextRuntime !== null) {
      this.runtime = nextRuntime;
      this.lastCheckpointAt = now;
    }
    if (this.pendingIntervention?.id === updated.id) {
      this.pendingIntervention = null;
    }
    return ok(this.emit());
  }

  private async deleteAllDataInternal(): Promise<Result<AppSnapshot>> {
    // Deliberately allowed while storage is blocked: deleting the unreadable
    // data is the only way out of that state.
    const deleted = await this.deps.repository.deleteAllData();
    if (!deleted.ok) {
      return err(deleted.error);
    }

    this.commit({
      settings: { ...defaultUserSettings },
      sessions: [],
      interventions: [],
      checkIns: [],
    });
    this.runtime = null;
    this.pendingIntervention = null;
    this.lastTickAt = null;
    this.lastCheckpointAt = null;
    this.lastDeliveredAt = null;
    this.storageError = null;
    this.storageWarning = null;
    return ok(this.emit());
  }

  /**
   * Ends any running session and writes once more, which also applies the
   * retention preference. Retention never depends on this running: the same
   * rules are enforced at load and on every write.
   */
  private async shutdownInternal(): Promise<Result<void>> {
    if (this.storageError !== null) {
      return err(this.storageError);
    }
    if (this.runtime !== null) {
      const ended = await this.endInternal('user-ended');
      if (!ended.ok) {
        return err(ended.error);
      }
    }
    const persisted = await this.persistAndCommit({});
    if (!persisted.ok) {
      return err(persisted.error);
    }
    return ok(undefined);
  }

  /* --------------------------------------------------------------- camera */

  private reportBlinkObservationInternal(input: unknown): Promise<Result<AppSnapshot>> {
    const parsed = parseWith(blinkObservationInputSchema, input);
    if (!parsed.ok) {
      return Promise.resolve(err(parsed.error));
    }
    const observation = parsed.value;
    const now = this.deps.clock.now();

    this.cameraState = observation.cameraState;
    this.blinkMetrics = recordObservation(this.blinkMetrics, {
      timestampMs: now.getTime(),
      validMs: observation.validObservationMs,
      blinks: observation.blinkDelta,
    });

    // Blink aggregates ride along with the next session checkpoint rather than
    // forcing a write of their own: they arrive every second or so, and writing
    // each one would defeat the point of a bounded checkpoint cadence.
    if (this.runtime !== null) {
      this.runtime = applyBlinkObservation(this.runtime, {
        blinkDelta: observation.blinkDelta,
        validObservationMs: observation.validObservationMs,
      });
    }

    return Promise.resolve(ok(this.emit()));
  }

  private reportCameraStateInternal(state: unknown): Promise<Result<AppSnapshot>> {
    const parsed = parseWith(cameraStateSchema, state);
    if (!parsed.ok) {
      return Promise.resolve(err(parsed.error));
    }
    this.cameraState = parsed.value;
    return Promise.resolve(ok(this.emit()));
  }

  private sendTestNotificationInternal(): Promise<Result<AppSnapshot>> {
    const delivery = this.deps.notifications.notify({
      title: 'Vision Workload notifications are working',
      body: 'This is what a suggestion will look like.',
    });

    if (delivery === 'unsupported') {
      return Promise.resolve(
        err('This system does not support desktop notifications. Suggestions stay in the window.'),
      );
    }
    if (delivery === 'failed') {
      return Promise.resolve(
        err('The notification could not be shown. Suggestions will still appear in the window.'),
      );
    }
    return Promise.resolve(ok(this.emit()));
  }

  /* ---------------------------------------------------------------- tick */

  private async tickInternal(): Promise<Result<AppSnapshot>> {
    if (this.storageError !== null) {
      return ok(this.buildSnapshot());
    }
    if (this.runtime?.session.status !== 'active') {
      return ok(this.buildSnapshot());
    }

    const now = this.deps.clock.now();
    const previous = this.lastTickAt ?? now;
    const deltaSeconds = Math.max(0, Math.round((now.getTime() - previous.getTime()) / 1000));
    this.lastTickAt = now;

    if (deltaSeconds === 0) {
      return ok(this.buildSnapshot());
    }

    const advanced = applyTick(
      this.runtime,
      { deltaSeconds, systemIdleSeconds: this.deps.activityMonitor.getSystemIdleSeconds() },
      this.deps.thresholds,
    );

    const suggestion = this.deps.policy.decide({
      state: advanced,
      loads: evaluateLoads({
        state: advanced,
        thresholds: this.deps.thresholds,
        mockSensorsEnabled: this.deps.environment.mockSensorsEnabled,
        now,
      }),
      settings: this.settings,
      thresholds: this.deps.thresholds,
      pendingIntervention: this.pendingIntervention,
      lastDeliveredAt: this.lastDeliveredAt,
      blink: this.currentBlinkSignal(now),
      now,
    });

    const newIntervention: Intervention | null =
      suggestion === null
        ? null
        : {
            id: this.deps.createId(),
            sessionId: advanced.session.id,
            type: suggestion.type,
            reason: suggestion.reason,
            trigger: suggestion.trigger,
            suggestedDurationSeconds: suggestion.suggestedDurationSeconds,
            deliveredAt: toIsoTimestamp(now),
            respondedAt: null,
            response: 'pending',
            // Recorded as not attempted until delivery is actually tried, below.
            notificationStatus: 'not-attempted',
            snoozedUntil: null,
            postInterventionRating: null,
          };

    const checkpointDue =
      this.lastCheckpointAt === null ||
      (now.getTime() - this.lastCheckpointAt.getTime()) / 1000 >=
        this.deps.thresholds.sessionCheckpointSeconds;

    if (newIntervention === null && !checkpointDue) {
      // Nothing durable changed. Counters advance in memory only; the last
      // checkpoint remains the recovery point, which is what it is for.
      this.runtime = advanced;
      return ok(this.emit());
    }

    const staged: SuppliedFields<PersistedState> = {
      sessions: this.withSession(this.sessions, toPersistedSession(advanced, now)),
    };
    if (newIntervention !== null) {
      staged.interventions = [...this.interventions, newIntervention];
    }

    const persisted = await this.persistAndCommit(staged);
    if (!persisted.ok) {
      // The suggestion is not shown and the checkpoint did not move, so a
      // crash now recovers to the last successful checkpoint. The counters
      // still advance because they are working state, and the failure is put
      // in front of the user rather than only in a log.
      this.runtime = advanced;
      this.storageWarning = `Recent activity could not be saved: ${persisted.error}`;
      this.emit();
      return err(persisted.error);
    }

    this.runtime = advanced;
    this.lastCheckpointAt = now;
    this.storageWarning = null;

    if (newIntervention !== null) {
      this.pendingIntervention = newIntervention;
      this.lastDeliveredAt = newIntervention.deliveredAt;

      // Passive mode keeps everything inside the window. Only assist mode is
      // allowed to interrupt with a system notification.
      const mayNotify =
        this.settings.interventionMode === 'assist' && this.settings.notificationsEnabled;

      if (mayNotify) {
        const definition = definitionFor(newIntervention.type);
        const delivery = this.deps.notifications.notify({
          title: definition.title,
          body: newIntervention.reason,
          interventionId: newIntervention.id,
        });
        // The outcome of delivery is recorded on the intervention. A failed or
        // unsupported notification leaves the suggestion in place — only the
        // desktop nudge is missing, and that fact is not hidden.
        await this.recordNotificationStatus(newIntervention, delivery);
      }

      this.deps.onInterventionDelivered?.(newIntervention);
    }

    return ok(this.emit());
  }

  /**
   * Persists how delivery went. Best-effort by design: the suggestion is
   * already saved and visible, so failing to record the notification outcome
   * must not undo it. The failure surfaces as a storage warning instead.
   */
  private async recordNotificationStatus(
    intervention: Intervention,
    status: 'delivered' | 'unsupported' | 'failed',
  ): Promise<void> {
    const updated: Intervention = { ...intervention, notificationStatus: status };
    const interventions = this.interventions.map((item) =>
      item.id === updated.id ? updated : item,
    );

    const persisted = await this.persistAndCommit({ interventions });
    if (!persisted.ok) {
      this.storageWarning = `A suggestion was shown but its delivery record could not be saved: ${persisted.error}`;
      return;
    }
    if (this.pendingIntervention?.id === updated.id) {
      this.pendingIntervention = updated;
    }
  }

  /**
   * The live blink figures for the UI.
   *
   * Note this reports the *summary's* signal reasoning, so the renderer never
   * has to decide for itself whether a number is trustworthy.
   */
  private buildBlinkMetrics(now: Date): BlinkMetrics {
    const summary = summariseBlinkMetrics(
      this.blinkMetrics,
      now.getTime(),
      toSignalState(this.cameraState),
    );

    return {
      sessionBlinkCount: this.runtime?.blinkCount ?? summary.sessionBlinkCount,
      blinksPerMinute: summary.blinksPerMinute,
      rateUnavailableReason: summary.rateUnavailableReason,
      validObservationSeconds: Math.floor((this.runtime?.validObservationMs ?? 0) / 1000),
      secondsSinceLastBlink:
        summary.msSinceLastBlink === null ? null : Math.floor(summary.msSinceLastBlink / 1000),
      windowSeconds: Math.floor(defaultBlinkMetricsConfig.windowMs / 1000),
      stale: summary.stale,
    };
  }

  /** The blink figures the rules may use, or nulls when nothing is trustworthy. */
  private currentBlinkSignal(now: Date): {
    blinksPerMinute: number | null;
    secondsSinceLastBlink: number | null;
    validObservationSeconds: number;
  } {
    const summary = summariseBlinkMetrics(
      this.blinkMetrics,
      now.getTime(),
      toSignalState(this.cameraState),
    );
    return {
      blinksPerMinute: summary.blinksPerMinute,
      secondsSinceLastBlink:
        summary.msSinceLastBlink === null ? null : Math.floor(summary.msSinceLastBlink / 1000),
      validObservationSeconds: Math.floor((this.runtime?.validObservationMs ?? 0) / 1000),
    };
  }

  /* ------------------------------------------------------- commit plumbing */

  private writableGuard(): Result<void> {
    if (this.storageError !== null) {
      return err(
        'Stored data could not be read, so nothing new can be saved. ' +
          'Use Delete all local data in Settings to start fresh.',
      );
    }
    return ok(undefined);
  }

  private stage(overrides: SuppliedFields<PersistedState>): PersistedState {
    return {
      settings: overrides.settings ?? this.settings,
      sessions: overrides.sessions ?? this.sessions,
      interventions: overrides.interventions ?? this.interventions,
      checkIns: overrides.checkIns ?? this.checkIns,
    };
  }

  /**
   * Writes the staged document and, only on success, commits it to memory.
   *
   * Retention is applied to what is written, every time, so the preference
   * governs the file rather than depending on an orderly shutdown. Under
   * `session-only` the current run stays in memory — so the dashboard still
   * works — while nothing about it reaches the disk.
   */
  private async persistAndCommit(
    overrides: SuppliedFields<PersistedState>,
  ): Promise<Result<AppSnapshot>> {
    const next = this.stage(overrides);
    const retained = applyRetention(
      next,
      next.settings.dataRetentionPreference,
      this.deps.clock.now(),
    );

    const saved = await this.deps.repository.save(retained.state);
    if (!saved.ok) {
      return err(saved.error);
    }

    this.commit(next.settings.dataRetentionPreference === 'session-only' ? next : retained.state);
    return ok(this.buildSnapshot());
  }

  /** The single synchronous commit point. */
  private commit(state: PersistedState): void {
    this.settings = state.settings;
    this.sessions = state.sessions;
    this.interventions = state.interventions;
    this.checkIns = state.checkIns;
  }

  private withSession(sessions: PersistedSession[], session: PersistedSession): PersistedSession[] {
    return [...sessions.filter((item) => item.id !== session.id), session];
  }

  /* -------------------------------------------------------------- snapshot */

  buildSnapshot(): AppSnapshot {
    const now = this.deps.clock.now();
    return {
      appVersion: this.deps.environment.appVersion,
      platform: this.deps.environment.platform,
      isDevelopment: this.deps.environment.isDevelopment,
      mockSensorsEnabled: this.deps.environment.mockSensorsEnabled,
      cameraFeaturesAvailable: this.deps.environment.cameraFeaturesAvailable,
      cameraState: this.cameraState,
      blinkMetrics: this.buildBlinkMetrics(now),
      thresholds: this.deps.thresholds,
      settings: { ...this.settings },
      session: this.runtime === null ? null : { ...this.runtime.session },
      currentSessionElapsedSeconds: this.runtime === null ? 0 : totalTrackedSeconds(this.runtime),
      loads: evaluateLoads({
        state: this.runtime,
        thresholds: this.deps.thresholds,
        mockSensorsEnabled: this.deps.environment.mockSensorsEnabled,
        now,
      }),
      pendingIntervention: this.pendingIntervention,
      recentInterventions: [...this.interventions].slice(-RECENT_RECORD_LIMIT).reverse(),
      recentCheckIns: [...this.checkIns].slice(-RECENT_RECORD_LIMIT).reverse(),
      lastSessionSummary: this.deriveLastSessionSummary(),
      storageError: this.storageError,
      storageWarning: this.storageWarning,
      generatedAt: toIsoTimestamp(now),
    };
  }

  /**
   * Derived rather than stored, so the summary survives a restart without a
   * second copy of the same facts that could disagree with the session record.
   */
  private deriveLastSessionSummary(): SessionSummary | null {
    const closed = this.sessions.filter((session) => !isOpenSession(session));
    if (closed.length === 0) {
      return null;
    }
    const latest = closed.reduce((newest, candidate) =>
      closureSortKey(candidate) >= closureSortKey(newest) ? candidate : newest,
    );

    const forSession = this.interventions.filter((item) => item.sessionId === latest.id);
    return {
      session: toMonitoringSession(latest),
      interventionsDelivered: forSession.length,
      interventionsCompleted: forSession.filter((item) => item.response === 'completed').length,
      interventionsDismissed: forSession.filter((item) => item.response === 'dismissed').length,
      checkInCount: this.checkIns.filter((item) => item.sessionId === latest.id).length,
      longestContinuousNearWorkSeconds: latest.longestContinuousNearWorkSeconds,
    };
  }

  private emit(): AppSnapshot {
    const snapshot = this.buildSnapshot();
    this.deps.onChange?.(snapshot);
    return snapshot;
  }
}
