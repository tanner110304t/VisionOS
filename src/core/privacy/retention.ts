import type { DataRetentionPreference, PersistedState } from '@shared/types/domain';

export const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export interface RetentionOutcome {
  state: PersistedState;
  /** True when at least one record was dropped. */
  changed: boolean;
  removed: { sessions: number; interventions: number; checkIns: number };
}

/**
 * A session is aged by when it finished, so a long session that started 31 days
 * ago but ended yesterday is not discarded mid-history. A session that has not
 * finished is aged by when it started.
 */
function sessionTimestamp(session: PersistedState['sessions'][number]): string {
  return session.endedAt ?? session.startedAt;
}

/**
 * Cutoff semantics, applied identically to every record type:
 * a record is removed when its timestamp is **strictly older** than
 * `now - 30 days`. A record exactly on the boundary is kept.
 *
 * A timestamp that cannot be parsed is kept. Data is never destroyed because
 * of a parsing bug; validation is the place where malformed records surface.
 */
function isExpired(timestamp: string, cutoffMs: number): boolean {
  const parsed = Date.parse(timestamp);
  if (Number.isNaN(parsed)) {
    return false;
  }
  return parsed < cutoffMs;
}

/**
 * Applies the user's retention preference to the whole document.
 *
 * This is the single place retention is decided. It is applied when the store
 * is loaded, when the preference changes, and again immediately before every
 * write, so what the setting promises is what actually remains on disk — never
 * something that depends on the process shutting down cleanly.
 */
export function applyRetention(
  state: PersistedState,
  preference: DataRetentionPreference,
  now: Date,
): RetentionOutcome {
  if (preference === 'keep-until-deleted') {
    return {
      state,
      changed: false,
      removed: { sessions: 0, interventions: 0, checkIns: 0 },
    };
  }

  if (preference === 'session-only') {
    const removed = {
      sessions: state.sessions.length,
      interventions: state.interventions.length,
      checkIns: state.checkIns.length,
    };
    const changed = removed.sessions + removed.interventions + removed.checkIns > 0;
    return {
      state: { settings: state.settings, sessions: [], interventions: [], checkIns: [] },
      changed,
      removed,
    };
  }

  const cutoffMs = now.getTime() - THIRTY_DAYS_MS;
  const sessions = state.sessions.filter((item) => !isExpired(sessionTimestamp(item), cutoffMs));
  const interventions = state.interventions.filter(
    (item) => !isExpired(item.deliveredAt, cutoffMs),
  );
  const checkIns = state.checkIns.filter((item) => !isExpired(item.recordedAt, cutoffMs));

  const removed = {
    sessions: state.sessions.length - sessions.length,
    interventions: state.interventions.length - interventions.length,
    checkIns: state.checkIns.length - checkIns.length,
  };

  return {
    state: { settings: state.settings, sessions, interventions, checkIns },
    changed: removed.sessions + removed.interventions + removed.checkIns > 0,
    removed,
  };
}
