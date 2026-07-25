import type { AppSnapshot, ThresholdConfig } from '@shared/contracts/ipc';
import type {
  Intervention,
  InterventionResponseInput,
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
import { toIsoTimestamp, type Clock } from '@core/domain/clock';
import type { IdFactory } from '@core/domain/identifiers';
import type { LocalRepository } from '@core/domain/repository';
import { defaultUserSettings } from '@core/domain/settings';
import { definitionFor } from '@core/interventions/catalog';
import type { InterventionPolicy } from '@core/interventions/interventionPolicy';
import { pruneByRetention } from '@core/privacy/retention';
import { evaluateLoads } from '@core/scoring';
import type { ActivityMonitor, NotificationAdapter } from '@core/sensors';
import {
  applyTick,
  endSession,
  pauseSession,
  resumeSession,
  startSession,
  totalTrackedSeconds,
  type SessionRuntimeState,
} from '@core/sessions/sessionState';

const RECENT_RECORD_LIMIT = 20;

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

export interface MonitoringEnvironment {
  appVersion: string;
  platform: string;
  isDevelopment: boolean;
  mockSensorsEnabled: boolean;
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
 * process so that a session survives window closes and — critically — stops when
 * the application quits.
 *
 * It depends only on interfaces (repository, clock, sensors, policy), so the
 * whole flow is testable without Electron.
 */
export class MonitoringService {
  private settings: UserSettings = { ...defaultUserSettings };
  private runtime: SessionRuntimeState | null = null;
  private interventions: Intervention[] = [];
  private checkIns: SymptomCheckIn[] = [];
  private pendingIntervention: Intervention | null = null;
  private lastSessionSummary: SessionSummary | null = null;
  private lastTickAt: Date | null = null;
  private lastDeliveredAt: string | null = null;
  private initialized = false;

  constructor(private readonly deps: MonitoringServiceDependencies) {}

  /** Loads persisted state and applies the retention preference. Idempotent. */
  async initialize(): Promise<Result<void>> {
    if (this.initialized) {
      return ok(undefined);
    }

    const settings = await this.deps.repository.loadSettings();
    if (!settings.ok) {
      return err(settings.error);
    }
    this.settings = settings.value;

    const interventions = await this.deps.repository.listInterventions();
    if (!interventions.ok) {
      return err(interventions.error);
    }
    const checkIns = await this.deps.repository.listCheckIns();
    if (!checkIns.ok) {
      return err(checkIns.error);
    }

    const now = this.deps.clock.now();
    this.interventions = pruneByRetention(
      interventions.value,
      this.settings.dataRetentionPreference,
      now,
      (item) => item.deliveredAt,
    );
    this.checkIns = pruneByRetention(
      checkIns.value,
      this.settings.dataRetentionPreference,
      now,
      (item) => item.recordedAt,
    );

    // A suggestion that outlived its session is stale; never resurrect it.
    this.pendingIntervention = null;
    this.initialized = true;
    return ok(undefined);
  }

  getSettings(): UserSettings {
    return { ...this.settings };
  }

  hasActiveSession(): boolean {
    return this.runtime !== null && this.runtime.session.status !== 'ended';
  }

  isMonitoringActive(): boolean {
    return this.runtime?.session.status === 'active';
  }

  /* ------------------------------------------------------------- lifecycle */

  async completeOnboarding(): Promise<Result<AppSnapshot>> {
    if (this.settings.onboardingCompletedAt !== null) {
      return ok(this.buildSnapshot());
    }
    return this.persistSettings({
      ...this.settings,
      onboardingCompletedAt: toIsoTimestamp(this.deps.clock.now()),
    });
  }

  async start(): Promise<Result<AppSnapshot>> {
    if (!this.settings.monitoringEnabled) {
      return err('Monitoring is turned off in Settings.');
    }
    if (this.hasActiveSession()) {
      return err('A session is already running.');
    }

    const now = this.deps.clock.now();
    this.runtime = startSession({ id: this.deps.createId(), startedAt: now });
    this.lastTickAt = now;
    this.lastDeliveredAt = null;
    this.pendingIntervention = null;

    const saved = await this.deps.repository.upsertSession(this.runtime.session);
    if (!saved.ok) {
      return err(saved.error);
    }
    return this.emit();
  }

  async pause(): Promise<Result<AppSnapshot>> {
    if (this.runtime === null) {
      return err('There is no session to pause.');
    }
    const paused = pauseSession(this.runtime);
    if (!paused.ok) {
      return err(paused.error);
    }
    this.runtime = paused.value;
    return this.persistCurrentSessionAndEmit();
  }

  async resume(): Promise<Result<AppSnapshot>> {
    if (this.runtime === null) {
      return err('There is no session to resume.');
    }
    const resumed = resumeSession(this.runtime);
    if (!resumed.ok) {
      return err(resumed.error);
    }
    this.runtime = resumed.value;
    this.lastTickAt = this.deps.clock.now();
    return this.persistCurrentSessionAndEmit();
  }

  async end(): Promise<Result<AppSnapshot>> {
    if (this.runtime === null) {
      return err('There is no session to end.');
    }
    const ended = endSession(this.runtime, this.deps.clock.now());
    if (!ended.ok) {
      return err(ended.error);
    }
    this.runtime = ended.value;

    // A suggestion still on screen when the session ends was never answered.
    if (this.pendingIntervention !== null) {
      await this.recordInterventionOutcome(this.pendingIntervention, 'expired', null);
      this.pendingIntervention = null;
    }

    const saved = await this.deps.repository.upsertSession(this.runtime.session);
    if (!saved.ok) {
      return err(saved.error);
    }

    this.lastSessionSummary = this.buildSummary(this.runtime);
    this.runtime = null;
    this.lastTickAt = null;
    return this.emit();
  }

  /* ------------------------------------------------------------------ tick */

  /**
   * Advances the session. Called on a fixed interval by the main process; the
   * elapsed time is measured from the clock rather than assumed, so a delayed
   * or coalesced timer does not distort durations.
   */
  async tick(): Promise<Result<AppSnapshot>> {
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

    this.runtime = applyTick(
      this.runtime,
      { deltaSeconds, systemIdleSeconds: this.deps.activityMonitor.getSystemIdleSeconds() },
      this.deps.thresholds,
    );

    const delivered = await this.evaluateInterventions(now);
    if (!delivered.ok) {
      return err(delivered.error);
    }

    return this.emit();
  }

  private async evaluateInterventions(now: Date): Promise<Result<void>> {
    if (this.runtime === null) {
      return ok(undefined);
    }

    const loads = evaluateLoads({
      state: this.runtime,
      thresholds: this.deps.thresholds,
      mockSensorsEnabled: this.deps.environment.mockSensorsEnabled,
      now,
    });

    const suggestion = this.deps.policy.decide({
      state: this.runtime,
      loads,
      settings: this.settings,
      thresholds: this.deps.thresholds,
      pendingIntervention: this.pendingIntervention,
      lastDeliveredAt: this.lastDeliveredAt,
      now,
    });

    if (suggestion === null) {
      return ok(undefined);
    }

    const intervention: Intervention = {
      id: this.deps.createId(),
      sessionId: this.runtime.session.id,
      type: suggestion.type,
      reason: suggestion.reason,
      suggestedDurationSeconds: suggestion.suggestedDurationSeconds,
      deliveredAt: toIsoTimestamp(now),
      respondedAt: null,
      response: 'pending',
      postInterventionRating: null,
    };

    const saved = await this.deps.repository.upsertIntervention(intervention);
    if (!saved.ok) {
      return err(saved.error);
    }

    this.pendingIntervention = intervention;
    this.lastDeliveredAt = intervention.deliveredAt;
    this.interventions = [...this.interventions, intervention];

    // Passive mode keeps everything inside the window. Only assist mode is
    // allowed to interrupt with a system notification.
    if (this.settings.interventionMode === 'assist' && this.settings.notificationsEnabled) {
      const definition = definitionFor(intervention.type);
      this.deps.notifications.notify({ title: definition.title, body: definition.instruction });
    }

    this.deps.onInterventionDelivered?.(intervention);
    return ok(undefined);
  }

  async respondToIntervention(input: unknown): Promise<Result<AppSnapshot>> {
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

    const updated = await this.recordInterventionOutcome(
      target,
      request.response,
      request.postInterventionRating,
    );
    if (!updated.ok) {
      return err(updated.error);
    }

    // Completing a distance-viewing reset is the user telling us they took the
    // break, so the near-work counter restarts. Dismissing changes nothing.
    if (request.response === 'completed' && this.runtime !== null) {
      this.runtime = {
        ...this.runtime,
        continuousNearWorkSeconds: 0,
        session: {
          ...this.runtime.session,
          meaningfulBreakCount: this.runtime.session.meaningfulBreakCount + 1,
        },
      };
      const saved = await this.deps.repository.upsertSession(this.runtime.session);
      if (!saved.ok) {
        return err(saved.error);
      }
    }

    if (this.pendingIntervention?.id === target.id) {
      this.pendingIntervention = null;
    }
    return this.emit();
  }

  private async recordInterventionOutcome(
    intervention: Intervention,
    response: Intervention['response'],
    rating: number | null,
  ): Promise<Result<void>> {
    const updated: Intervention = {
      ...intervention,
      response,
      respondedAt: toIsoTimestamp(this.deps.clock.now()),
      postInterventionRating: rating,
    };
    const saved = await this.deps.repository.upsertIntervention(updated);
    if (!saved.ok) {
      return err(saved.error);
    }
    this.interventions = this.interventions.map((item) =>
      item.id === updated.id ? updated : item,
    );
    return ok(undefined);
  }

  /* -------------------------------------------------------------- check-in */

  async submitCheckIn(input: unknown): Promise<Result<AppSnapshot>> {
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

    const saved = await this.deps.repository.addCheckIn(checkIn);
    if (!saved.ok) {
      return err(saved.error);
    }
    this.checkIns = [...this.checkIns, checkIn];
    return this.emit();
  }

  /* -------------------------------------------------------------- settings */

  async updateSettings(update: unknown): Promise<Result<AppSnapshot>> {
    const parsed = parseWith(userSettingsUpdateSchema, update);
    if (!parsed.ok) {
      return err(parsed.error);
    }
    const requested: UserSettingsUpdate = parsed.value;
    const next: UserSettings = mergeDefined(this.settings, requested);

    // Turning monitoring off must actually stop monitoring, not just relabel it.
    const mustStop = !next.monitoringEnabled && this.hasActiveSession();
    const result = await this.persistSettings(next);
    if (!result.ok) {
      return result;
    }
    if (mustStop) {
      return this.end();
    }
    return result;
  }

  private async persistSettings(next: UserSettings): Promise<Result<AppSnapshot>> {
    const saved = await this.deps.repository.saveSettings(next);
    if (!saved.ok) {
      return err(saved.error);
    }
    this.settings = next;
    return this.emit();
  }

  /* ------------------------------------------------------------------ data */

  async deleteAllData(): Promise<Result<AppSnapshot>> {
    if (this.hasActiveSession()) {
      const ended = await this.end();
      if (!ended.ok) {
        return ended;
      }
    }

    const deleted = await this.deps.repository.deleteAllData();
    if (!deleted.ok) {
      return err(deleted.error);
    }

    this.settings = { ...defaultUserSettings };
    this.interventions = [];
    this.checkIns = [];
    this.pendingIntervention = null;
    this.lastSessionSummary = null;
    this.runtime = null;
    this.lastTickAt = null;
    this.lastDeliveredAt = null;

    // Deleting everything includes the record that onboarding was seen, so the
    // user is returned to a genuinely fresh state rather than a partial one.
    const saved = await this.deps.repository.saveSettings(this.settings);
    if (!saved.ok) {
      return err(saved.error);
    }
    return this.emit();
  }

  /**
   * Ends any running session and honours `session-only` retention. Called on
   * quit so that nothing keeps observing and nothing is left behind.
   */
  async shutdown(): Promise<Result<void>> {
    if (this.hasActiveSession()) {
      const ended = await this.end();
      if (!ended.ok) {
        return err(ended.error);
      }
    }
    if (this.settings.dataRetentionPreference === 'session-only') {
      const deleted = await this.deps.repository.deleteAllData();
      if (!deleted.ok) {
        return err(deleted.error);
      }
    }
    return ok(undefined);
  }

  /* -------------------------------------------------------------- snapshot */

  buildSnapshot(): AppSnapshot {
    const now = this.deps.clock.now();
    return {
      appVersion: this.deps.environment.appVersion,
      platform: this.deps.environment.platform,
      isDevelopment: this.deps.environment.isDevelopment,
      mockSensorsEnabled: this.deps.environment.mockSensorsEnabled,
      cameraFeaturesAvailable: false,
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
      lastSessionSummary: this.lastSessionSummary,
      generatedAt: toIsoTimestamp(now),
    };
  }

  private buildSummary(state: SessionRuntimeState): SessionSummary {
    const forSession = this.interventions.filter((item) => item.sessionId === state.session.id);
    return {
      session: { ...state.session },
      interventionsDelivered: forSession.length,
      interventionsCompleted: forSession.filter((item) => item.response === 'completed').length,
      interventionsDismissed: forSession.filter((item) => item.response === 'dismissed').length,
      checkInCount: this.checkIns.filter((item) => item.sessionId === state.session.id).length,
      longestContinuousNearWorkSeconds: state.longestContinuousNearWorkSeconds,
    };
  }

  private async persistCurrentSessionAndEmit(): Promise<Result<AppSnapshot>> {
    if (this.runtime !== null) {
      const saved = await this.deps.repository.upsertSession(this.runtime.session);
      if (!saved.ok) {
        return err(saved.error);
      }
    }
    return this.emit();
  }

  private emit(): Result<AppSnapshot> {
    const snapshot = this.buildSnapshot();
    this.deps.onChange?.(snapshot);
    return ok(snapshot);
  }
}
