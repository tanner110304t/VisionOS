import type {
  Intervention,
  MonitoringSession,
  SymptomCheckIn,
  UserSettings,
} from '@shared/types/domain';
import { ok, type Result } from '@shared/types/result';
import type { LocalRepository } from '@core/domain/repository';
import { defaultUserSettings } from '@core/domain/settings';

/**
 * A repository that keeps everything in memory. Used by tests, and by the
 * `session-only` retention preference where nothing should outlive the process.
 */
export class InMemoryRepository implements LocalRepository {
  private settings: UserSettings = { ...defaultUserSettings };
  private sessions: MonitoringSession[] = [];
  private interventions: Intervention[] = [];
  private checkIns: SymptomCheckIn[] = [];

  loadSettings(): Promise<Result<UserSettings>> {
    return Promise.resolve(ok({ ...this.settings }));
  }

  saveSettings(settings: UserSettings): Promise<Result<void>> {
    this.settings = { ...settings };
    return Promise.resolve(ok(undefined));
  }

  listSessions(): Promise<Result<MonitoringSession[]>> {
    return Promise.resolve(ok(this.sessions.map((session) => ({ ...session }))));
  }

  upsertSession(session: MonitoringSession): Promise<Result<void>> {
    this.sessions = [...this.sessions.filter((item) => item.id !== session.id), { ...session }];
    return Promise.resolve(ok(undefined));
  }

  listInterventions(): Promise<Result<Intervention[]>> {
    return Promise.resolve(ok(this.interventions.map((item) => ({ ...item }))));
  }

  upsertIntervention(intervention: Intervention): Promise<Result<void>> {
    this.interventions = [
      ...this.interventions.filter((item) => item.id !== intervention.id),
      { ...intervention },
    ];
    return Promise.resolve(ok(undefined));
  }

  listCheckIns(): Promise<Result<SymptomCheckIn[]>> {
    return Promise.resolve(ok(this.checkIns.map((item) => ({ ...item }))));
  }

  addCheckIn(checkIn: SymptomCheckIn): Promise<Result<void>> {
    this.checkIns = [...this.checkIns, { ...checkIn }];
    return Promise.resolve(ok(undefined));
  }

  deleteAllData(): Promise<Result<void>> {
    this.settings = { ...defaultUserSettings };
    this.sessions = [];
    this.interventions = [];
    this.checkIns = [];
    return Promise.resolve(ok(undefined));
  }

  describeLocation(): string {
    return 'in-memory (nothing is written to disk)';
  }
}
