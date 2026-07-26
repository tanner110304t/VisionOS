import type { PersistedState } from '@shared/types/domain';
import { err, ok, type Result } from '@shared/types/result';
import type { LoadedState, LocalRepository } from '@core/domain/repository';
import { defaultUserSettings } from '@core/domain/settings';

function emptyState(): PersistedState {
  return {
    settings: { ...defaultUserSettings },
    sessions: [],
    interventions: [],
    checkIns: [],
  };
}

/**
 * A repository that keeps the document in memory, obeying the same contract as
 * the JSON one. Used by tests, where `failNextSaves` makes a persistence
 * failure deterministic instead of something that has to be simulated with
 * timing.
 */
export class InMemoryRepository implements LocalRepository {
  private state: PersistedState = emptyState();
  private failuresRemaining = 0;
  private failureMessage = 'Simulated persistence failure.';

  /** Number of completed saves, so tests can assert nothing was written. */
  saveCount = 0;

  /**
   * Awaited before each save. Lets a test hold a write open at a known point
   * and drive an interleaving deterministically, instead of racing a timer.
   */
  onBeforeSave: (() => Promise<void>) | null = null;

  constructor(initial?: PersistedState) {
    if (initial !== undefined) {
      this.state = structuredClone(initial);
    }
  }

  /** Makes the next `count` saves fail, for atomicity tests. */
  failNextSaves(count: number, message?: string): void {
    this.failuresRemaining = count;
    if (message !== undefined) {
      this.failureMessage = message;
    }
  }

  load(): Promise<Result<LoadedState>> {
    return Promise.resolve(
      ok({ state: structuredClone(this.state), migrated: false, appliedSteps: [] }),
    );
  }

  async save(state: PersistedState): Promise<Result<void>> {
    if (this.onBeforeSave !== null) {
      await this.onBeforeSave();
    }
    if (this.failuresRemaining > 0) {
      this.failuresRemaining -= 1;
      return err(this.failureMessage);
    }
    this.state = structuredClone(state);
    this.saveCount += 1;
    return ok(undefined);
  }

  deleteAllData(): Promise<Result<void>> {
    if (this.failuresRemaining > 0) {
      this.failuresRemaining -= 1;
      return Promise.resolve(err(this.failureMessage));
    }
    this.state = emptyState();
    this.saveCount += 1;
    return Promise.resolve(ok(undefined));
  }

  describeLocation(): string {
    return 'in-memory (nothing is written to disk)';
  }

  /** Test helper: the document as it would be on disk right now. */
  peek(): PersistedState {
    return structuredClone(this.state);
  }
}
