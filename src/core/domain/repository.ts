import type {
  Intervention,
  MonitoringSession,
  SymptomCheckIn,
  UserSettings,
} from '@shared/types/domain';
import type { Result } from '@shared/types/result';

/**
 * The persistence contract. Storage is local-only by design; nothing in this
 * interface can express a remote destination.
 *
 * Reads return `Result` because a stored file can be missing, unreadable, or
 * hand-edited into an invalid shape, and those are expected conditions rather
 * than crashes.
 */
export interface LocalRepository {
  loadSettings(): Promise<Result<UserSettings>>;
  saveSettings(settings: UserSettings): Promise<Result<void>>;

  listSessions(): Promise<Result<MonitoringSession[]>>;
  upsertSession(session: MonitoringSession): Promise<Result<void>>;

  listInterventions(): Promise<Result<Intervention[]>>;
  upsertIntervention(intervention: Intervention): Promise<Result<void>>;

  listCheckIns(): Promise<Result<SymptomCheckIn[]>>;
  addCheckIn(checkIn: SymptomCheckIn): Promise<Result<void>>;

  /** Removes every stored record and restores default settings. */
  deleteAllData(): Promise<Result<void>>;

  /** Absolute path of the local data location, shown in Settings. */
  describeLocation(): string;
}
