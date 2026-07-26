import type { PersistedState } from '@shared/types/domain';
import type { Result } from '@shared/types/result';

export interface LoadedState {
  state: PersistedState;
  /** True when stored data was upgraded to the current version on load. */
  migrated: boolean;
  /** Migration steps applied, for logging. Empty when nothing was migrated. */
  appliedSteps: string[];
}

/**
 * The persistence contract. Storage is local-only by design; nothing in this
 * interface can express a remote destination.
 *
 * It is deliberately document-oriented rather than per-record. The whole state
 * is read once and written once, so a save is a single atomic replacement and
 * there is no read-modify-write window in which two callers can lose each
 * other's changes. Per-record methods would reintroduce exactly that race.
 *
 * `load` returns `Result` because a stored file can be missing, unreadable,
 * hand-edited, or written by a newer build — all expected conditions rather
 * than crashes.
 */
export interface LocalRepository {
  load(): Promise<Result<LoadedState>>;

  /** Replaces the entire stored document atomically. */
  save(state: PersistedState): Promise<Result<void>>;

  /**
   * Removes every record this application owns, including any orphaned
   * temporary or backup files, and leaves the store in a usable empty state.
   */
  deleteAllData(): Promise<Result<void>>;

  /** Absolute path of the local data location, shown in Settings. */
  describeLocation(): string;
}
