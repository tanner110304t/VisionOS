import type {
  AppSnapshot,
  BlinkMetrics,
  CameraState,
  InsightsSummary,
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
import { summariseInsights } from '@core/insights/insightsSummary';
import type { AdaptiveContext, InterventionPolicy } from '@core/interventions/interventionPolicy';
import { buildPilotExport, participantCodeFrom, type ExportFile } from '@core/pilot/pilotExport';
import { applyRetention } from '@core/privacy/retention';
import type { CalibrationStatus } from '@core/vision/calibrationState';
import { evaluateLoads } from '@core/scoring';
import type { ActivityMonitor, NotificationAdapter } from '@core/sensors';
import {
  applyBlinkObservation,
  applyTick,
  endSession,
  isOpenSession,
  markCameraUsed,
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
 * Whether a reported camera state proves the pipeline actually opened the
 * camera and processed frames.
 *
 * `tracking`, `no-face`, and `poor-signal` are only ever reported after
 * `getUserMedia` resolved and sampling began, so each is proof. `camera-lost`
 * likewise: a track can only end if it existed, which means the device was
 * opened and its indicator lit. `starting` is set *before* `getUserMedia`
 * resolves, and every startup failure means capture never happened — so none of
 * those count. `suspended` is a release, not an acquisition. A preference toggle
 * proves nothing at all.
 */
function cameraStateProvesCapture(camera: CameraState): boolean {
  return (
    camera === 'tracking' ||
    camera === 'no-face' ||
    camera === 'poor-signal' ||
    camera === 'camera-lost'
  );
}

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
    // Everything below is time we did not see anything. A camera that was lost
    // or released while the machine slept is reported to the user distinctly,
    // but for the denominator it is indistinguishable from the camera being
    // off — and it must be, or absence would read as time spent not blinking.
    case 'disabled':
    case 'permission-denied':
    case 'no-camera':
    case 'camera-busy':
    case 'model-unavailable':
    case 'initialisation-failed':
    case 'camera-lost':
    case 'suspended':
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

/** Everything an export needs, with the writing left to the caller. */
export interface PreparedPilotExport {
  files: ExportFile[];
  participantCode: string;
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
  /**
   * Whether the machine is in a state where capturing is allowed at all —
   * false while locked, asleep, or quitting. Read fresh on every snapshot
   * rather than cached, because it changes outside this service's control.
   *
   * The service does not enforce it; the main process refuses the permission
   * and the renderer releases the camera. It appears here so the renderer can
   * be told, and so the UI can explain a released camera instead of showing a
   * status that has quietly stopped being true.
   */
  captureAllowedByLifecycle?: () => boolean;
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

  /* ------------------------------------------------ adaptive delivery state */

  /**
   * Epoch milliseconds of recent deliveries, pruned to the last hour.
   *
   * Deliberately not per-session. The hourly ceiling is a promise about how
   * often the user is interrupted, and someone who ends a session and starts
   * another has not stopped being the same person at the same desk. Resetting
   * it per session would turn the ceiling into something a restart defeats.
   */
  private deliveryTimestampsMs: number[] = [];

  /**
   * Consecutive dismissals with no completion since. Drives the cooldown
   * backoff. Survives session boundaries for the same reason as above.
   */
  private consecutiveDismissals = 0;

  /**
   * Recommendations that were dismissed, or completed with no relief reported.
   * Feeds the persistent-pattern state, and through it the symptom guidance.
   */
  private unresolvedRecommendations = 0;

  /**
   * When a recovery was last *completed*, however it was initiated.
   *
   * Distinct from `lastDeliveredAt`, which records when the product last spoke.
   * A user can complete a break long after being prompted, or without being
   * prompted at all, and "should we suggest a break now?" depends on when they
   * last took one rather than on when we last mentioned it.
   */
  private recoveryCompletedAtMs: number | null = null;

  /** What the detector knows about the user's eyes, reported by the renderer. */
  private calibration: CalibrationStatus = 'not-started';
  /** Experimental completeness share. Reported, never allowed to trigger. */
  private completeBlinkShare: number | null = null;

  /** Set when stored data is unreadable. Blocks writes until data is deleted. */
  private storageError: string | null = null;
  /** Set when a background write failed while the session kept running. */
  private storageWarning: string | null = null;
  private initialized = false;

  /**
   * The last computed insights summary, with the inputs it was computed from.
   *
   * `buildSnapshot` runs on every tick — once a second while a session is
   * active — and the summary is an O(records) scan over the entire stored
   * history, which under `keep-until-deleted` retention grows without bound.
   * Recomputing it every second would make the application slowly worse the
   * longer someone used it, which is a poor property for a product whose whole
   * proposition is being left running.
   *
   * Invalidation is by identity rather than by content hash: `commit` is the
   * only thing that replaces these arrays, and it replaces them whenever a
   * record changes, so a reference comparison is exact rather than approximate.
   * The day key is carried too, because the buckets are local calendar days and
   * they move at midnight without any record changing.
   */
  private insightsCache: {
    summary: InsightsSummary;
    dayKey: string;
    sessions: PersistedSession[];
    interventions: Intervention[];
    checkIns: SymptomCheckIn[];
  } | null = null;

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

  /**
   * The user has asked for a recovery sequence themselves.
   *
   * Deliberately not routed through the intervention policy. Every rule in that
   * policy answers "should we interrupt this person?", and the answer here is
   * already known — they interrupted themselves. Applying a cooldown, an hourly
   * ceiling, or quiet hours to a request the user just made would be the
   * product refusing to help someone who asked for help, which no reading of
   * the timing rules justifies.
   *
   * It is recorded with `origin: 'user-requested'` so it can never be pooled
   * with automatic suggestions when judging whether the timing rules work.
   */
  requestRescue(): Promise<Result<AppSnapshot>> {
    return this.queue.run(() => this.requestRescueInternal());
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

  /**
   * Builds the pilot export files, minting a participant code if this
   * installation does not have one yet.
   *
   * Goes through the queue like every other write, because it can persist the
   * new code — and a code written outside the single-writer boundary could be
   * lost by a concurrent save, leaving two exports from the same machine
   * carrying different identities.
   *
   * It returns file *contents*. Nothing here touches the file system, opens a
   * dialog, or knows where the user wants the result: the main process owns
   * all of that, so this stays testable and cannot write anywhere by accident.
   */
  preparePilotExport(): Promise<Result<PreparedPilotExport>> {
    return this.queue.run(() => this.preparePilotExportInternal());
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
    const { kind, ...scales } = values;

    const checkIn: SymptomCheckIn = {
      ...scales,
      id: this.deps.createId(),
      recordedAt: toIsoTimestamp(this.deps.clock.now()),
      sessionId: this.runtime?.session.id ?? null,
      // Absent means the user opened the screen and filled it in, which is what
      // every check-in was before the baseline and end-of-day flows existed.
      kind: kind ?? 'ad-hoc',
    };

    const persisted = await this.persistAndCommit({ checkIns: [...this.checkIns, checkIn] });
    if (!persisted.ok) {
      return persisted;
    }
    return ok(this.emit());
  }

  private async preparePilotExportInternal(): Promise<Result<PreparedPilotExport>> {
    if (this.storageError !== null) {
      // Exporting from a document that could not be read would produce a file
      // that silently omits whatever failed to parse.
      return err(
        'Stored data could not be read, so an export would be incomplete. ' +
          'Resolve the storage problem first.',
      );
    }

    let participantCode = this.settings.pilotParticipantCode;
    if (participantCode === null) {
      participantCode = participantCodeFrom(this.deps.createId());
      // Persisted before the files are built, so the same installation cannot
      // hand out two different codes if a later export happens to race this one.
      const saved = await this.persistAndCommit({
        settings: { ...this.settings, pilotParticipantCode: participantCode },
      });
      if (!saved.ok) {
        return err(saved.error);
      }
      this.emit();
    }

    const files = buildPilotExport({
      state: {
        settings: this.settings,
        sessions: this.sessions,
        interventions: this.interventions,
        checkIns: this.checkIns,
      },
      participantCode,
      appVersion: this.deps.environment.appVersion,
      exportedAt: this.deps.clock.now(),
    });

    return ok({ files, participantCode });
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
      // Absent means the user was not asked or declined to say. Kept as null
      // rather than defaulted to "same", which would be putting words in their
      // mouth and would quietly bias every later comparison toward "no effect".
      perceivedRelief: request.perceivedRelief ?? target.perceivedRelief,
      wasDisruptive: request.wasDisruptive ?? target.wasDisruptive,
    };

    this.recordResponseForAdaptation(updated, now);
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

    // Everything the user's own behaviour taught this process, cleared too.
    //
    // The button says "delete everything permanently", and until this existed
    // that was not true: the rolling blink window, the experimental
    // completeness share, the record of when they were last interrupted, their
    // dismissal streak, and when they last took a break all survived in memory
    // and went on steering the product. Someone who deletes their data and
    // finds the application still counting their interruptions against them has
    // been told something false, and none of it is any less theirs for having
    // never reached the disk.
    this.blinkMetrics = createBlinkMetricsState();
    this.cameraState = 'disabled';
    this.calibration = 'not-started';
    this.completeBlinkShare = null;
    this.deliveryTimestampsMs = [];
    this.consecutiveDismissals = 0;
    this.unresolvedRecommendations = 0;
    this.recoveryCompletedAtMs = null;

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
    this.calibration = observation.calibration;
    // Stored for display only. `assessRecovery` excludes experimental factors
    // from the total that decides whether to interrupt, so this cannot reach a
    // delivery decision however it moves.
    this.completeBlinkShare = observation.completeBlinkShare;
    this.blinkMetrics = recordObservation(this.blinkMetrics, {
      timestampMs: now.getTime(),
      validMs: observation.validObservationMs,
      blinks: observation.blinkDelta,
    });

    // Blink aggregates ride along with the next session checkpoint rather than
    // forcing a write of their own: they arrive every second or so, and writing
    // each one would defeat the point of a bounded checkpoint cadence.
    if (this.runtime !== null) {
      // Historical camera use is recorded in the same synchronous step as the
      // aggregates it explains. An observation carrying real signal is itself
      // proof that capture happened, so this holds even if the camera-state
      // message that would also have proved it never arrives or arrives later.
      const provesCapture =
        observation.blinkDelta > 0 ||
        observation.validObservationMs > 0 ||
        cameraStateProvesCapture(observation.cameraState);

      const advanced = applyBlinkObservation(this.runtime, {
        blinkDelta: observation.blinkDelta,
        validObservationMs: observation.validObservationMs,
      });
      this.runtime = provesCapture ? markCameraUsed(advanced) : advanced;
    }

    return Promise.resolve(ok(this.emit()));
  }

  private reportCameraStateInternal(state: unknown): Promise<Result<AppSnapshot>> {
    const parsed = parseWith(cameraStateSchema, state);
    if (!parsed.ok) {
      return Promise.resolve(err(parsed.error));
    }
    this.cameraState = parsed.value;
    if (this.runtime !== null && cameraStateProvesCapture(parsed.value)) {
      this.runtime = markCameraUsed(this.runtime);
    }
    return Promise.resolve(ok(this.emit()));
  }

  /**
   * Creates a user-requested recovery and makes it the pending suggestion, so
   * the same prompt surface the automatic path uses can show it.
   *
   * A distance-viewing reset is offered because it is the action that addresses
   * the most causes of end-of-day discomfort at once, and because it is the one
   * this product can guide honestly — look at something genuinely far away. No
   * claim is made or implied about why the user feels how they feel.
   */
  private async requestRescueInternal(): Promise<Result<AppSnapshot>> {
    const writable = this.writableGuard();
    if (!writable.ok) {
      return err(writable.error);
    }
    if (this.runtime === null) {
      return err('Start a session before asking for a recovery break.');
    }
    if (this.pendingIntervention !== null) {
      // Already something on screen. Returning it rather than stacking a second
      // prompt, so the button is idempotent rather than a way to queue prompts.
      return ok(this.buildSnapshot());
    }

    const now = this.deps.clock.now();
    const definition = definitionFor('distance-viewing-reset');
    const rescue: Intervention = {
      id: this.deps.createId(),
      sessionId: this.runtime.session.id,
      type: definition.type,
      reason: 'You asked for a recovery break.',
      trigger: 'user-requested',
      suggestedDurationSeconds: this.deps.thresholds.distanceViewingResetSeconds,
      deliveredAt: toIsoTimestamp(now),
      respondedAt: null,
      response: 'pending',
      // No desktop notification: the user is already looking at the window.
      notificationStatus: 'not-attempted',
      snoozedUntil: null,
      postInterventionRating: null,
      origin: 'user-requested',
      perceivedRelief: null,
      wasDisruptive: null,
    };

    const persisted = await this.persistAndCommit({
      interventions: [...this.interventions, rescue],
    });
    if (!persisted.ok) {
      return persisted;
    }

    this.pendingIntervention = rescue;
    // Deliberately does not touch `lastDeliveredAt`, the hourly count, or the
    // dismissal state. Asking for help is not the product interrupting, and
    // must not make the product quieter afterwards.
    return ok(this.emit());
  }

  private async sendTestNotificationInternal(): Promise<Result<AppSnapshot>> {
    // Carrying a real intervention id when one exists makes this exercise the
    // production click route — restore, focus, and open that suggestion —
    // rather than only the delivery half. No record is created or altered: the
    // notification points at history that already exists.
    const routable = this.interventions.at(-1) ?? null;

    const outcome = await this.deps.notifications.notify({
      title: 'Visual Recovery notifications are working',
      body:
        routable === null
          ? 'This is what a suggestion will look like.'
          : 'This is what a suggestion will look like. Click it to open your last suggestion.',
      ...(routable === null ? {} : { interventionId: routable.id }),
    });

    if (outcome.state === 'delivered') {
      return ok(this.emit());
    }
    // The adapter knows why; repeating it here is how the user finds out.
    return err(outcome.reason ?? 'The notification could not be shown.');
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
      adaptive: this.adaptiveContext(now),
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
            origin: 'automatic',
            perceivedRelief: null,
            wasDisruptive: null,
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
      // Counted once the suggestion is durably recorded, not when it was
      // decided on: a delivery that failed to persist never reached the user
      // and must not spend their hourly budget.
      this.recordDelivery(now);

      // Passive mode keeps everything inside the window. Only assist mode is
      // allowed to interrupt with a system notification.
      const mayNotify =
        this.settings.interventionMode === 'assist' && this.settings.notificationsEnabled;

      if (mayNotify) {
        const definition = definitionFor(newIntervention.type);
        const outcome = await this.deps.notifications.notify({
          title: definition.title,
          body: newIntervention.reason,
          interventionId: newIntervention.id,
        });
        // The outcome of delivery is recorded on the intervention. A failed or
        // unsupported notification leaves the suggestion in place — only the
        // desktop nudge is missing, and that fact is not hidden.
        await this.recordNotificationStatus(newIntervention, outcome.delivery);
      }

      this.deps.onInterventionDelivered?.(newIntervention);
    }

    return ok(this.emit());
  }

  /**
   * Folds a response into the state that makes the product quieter or louder.
   *
   * Only automatic suggestions count. A rescue the user asked for says nothing
   * about whether the timing rules are interrupting well — treating a dismissed
   * rescue as evidence of bad timing would make the product back off from
   * someone who is actively seeking help.
   */
  private recordResponseForAdaptation(intervention: Intervention, now: Date): void {
    // Recorded for both origins, before the automatic-only gate below.
    //
    // A completed recovery is the same fact whoever asked for it: the user has
    // just rested their eyes. Suggesting they do it again moments later is the
    // product ignoring what it watched them do. The rescue path is where this
    // actually bit — it sets no delivery time, so before this the very next
    // tick could fire an automatic suggestion at someone who had that instant
    // finished a break they requested themselves.
    if (intervention.response === 'completed') {
      this.recoveryCompletedAtMs = now.getTime();
    }

    // Everything below is evidence about the *timing rules*, and a recovery the
    // user asked for says nothing about them.
    if (intervention.origin !== 'automatic') {
      return;
    }

    if (intervention.response === 'completed') {
      this.consecutiveDismissals = 0;
      // Completed and no relief reported leaves the pattern unresolved. A user
      // who said they felt better has resolved it; one who was never asked has
      // told us nothing, and "nothing" is not "resolved".
      if (intervention.perceivedRelief === 'better') {
        this.unresolvedRecommendations = 0;
      } else {
        this.unresolvedRecommendations += 1;
      }
      return;
    }

    if (intervention.response === 'dismissed') {
      this.consecutiveDismissals += 1;
      this.unresolvedRecommendations += 1;
    }
    // A snooze is neither. The user has deferred, not refused, so nothing about
    // how willing they are to be interrupted has changed.
  }

  /* --------------------------------------------- adaptive delivery context */

  /**
   * The live facts the adaptive policy cannot derive for itself.
   *
   * Assembled here because every one of them is a property of the running
   * application rather than of the session or the rules: how often the user has
   * already been interrupted, whether they have been dismissing prompts, what
   * the detector currently knows, and the local time.
   */
  private adaptiveContext(now: Date): AdaptiveContext {
    this.pruneDeliveries(now);
    return {
      calibration: this.calibration,
      completeBlinkShare: this.completeBlinkShare,
      // No per-user completeness baseline is modelled yet, so the completeness
      // factor stands down entirely. It is experimental in any case and is
      // excluded from delivery decisions by `assessRecovery`; leaving this null
      // means it is not even computed, rather than computed and then discarded.
      personalCompleteBlinkShare: null,
      recentReportedDiscomfort: this.recentReportedDiscomfort(now),
      interventionsInLastHour: this.deliveryTimestampsMs.length,
      consecutiveDismissals: this.consecutiveDismissals,
      unresolvedRecommendations: this.unresolvedRecommendations,
      secondsSinceRecoveryCompleted:
        this.recoveryCompletedAtMs === null
          ? null
          : (now.getTime() - this.recoveryCompletedAtMs) / 1000,
      localMinuteOfDay: now.getHours() * 60 + now.getMinutes(),
      // No focus-mode control exists yet. Reported as false rather than omitted
      // so the policy has one shape, and deliberately not surfaced in settings:
      // a control that does nothing is worse than no control.
      focusModeActive: false,
    };
  }

  private pruneDeliveries(now: Date): void {
    const cutoff = now.getTime() - 60 * 60 * 1000;
    this.deliveryTimestampsMs = this.deliveryTimestampsMs.filter((timestamp) => timestamp > cutoff);
  }

  /**
   * The worst discomfort the user has reported in the last hour, or null.
   *
   * Bounded to an hour because a rating from this morning is not a fact about
   * now, and letting it persist would keep recommending recovery all day on the
   * strength of one bad moment.
   */
  private recentReportedDiscomfort(now: Date): number | null {
    const cutoff = now.getTime() - 60 * 60 * 1000;
    const recent = this.checkIns.filter((checkIn) => Date.parse(checkIn.recordedAt) > cutoff);
    if (recent.length === 0) {
      return null;
    }
    return Math.max(...recent.map((checkIn) => checkIn.overallDiscomfort));
  }

  /** Records that a suggestion went out, for the hourly ceiling. */
  private recordDelivery(now: Date): void {
    this.deliveryTimestampsMs.push(now.getTime());
    this.pruneDeliveries(now);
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
      noBlinksDespiteSignal: summary.noBlinksDespiteSignal,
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
      captureAllowedByLifecycle: this.deps.captureAllowedByLifecycle?.() ?? true,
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
      insights: this.buildInsights(now),
      lastSessionSummary: this.deriveLastSessionSummary(),
      storageError: this.storageError,
      storageWarning: this.storageWarning,
      generatedAt: toIsoTimestamp(now),
    };
  }

  /** See `insightsCache` for why this is not simply recomputed each time. */
  private buildInsights(now: Date): InsightsSummary {
    const dayKey = `${String(now.getFullYear())}-${String(now.getMonth())}-${String(now.getDate())}`;
    const cached = this.insightsCache;
    if (
      cached !== null &&
      cached.dayKey === dayKey &&
      cached.sessions === this.sessions &&
      cached.interventions === this.interventions &&
      cached.checkIns === this.checkIns
    ) {
      return cached.summary;
    }

    const summary = summariseInsights({
      sessions: this.sessions,
      interventions: this.interventions,
      checkIns: this.checkIns,
      now,
    });
    this.insightsCache = {
      summary,
      dayKey,
      sessions: this.sessions,
      interventions: this.interventions,
      checkIns: this.checkIns,
    };
    return summary;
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
