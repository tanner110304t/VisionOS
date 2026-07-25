import type { DataRetentionPreference } from '@shared/types/domain';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Applies the user's retention preference by dropping records that are older
 * than it allows. `session-only` keeps nothing across restarts; the caller is
 * responsible for invoking this at load and save time.
 */
export function pruneByRetention<T>(
  records: readonly T[],
  preference: DataRetentionPreference,
  now: Date,
  timestampOf: (record: T) => string,
): T[] {
  if (preference === 'keep-until-deleted') {
    return [...records];
  }
  if (preference === 'session-only') {
    return [];
  }

  const cutoff = now.getTime() - THIRTY_DAYS_MS;
  return records.filter((record) => {
    const timestamp = Date.parse(timestampOf(record));
    // An unparseable timestamp cannot be aged out safely; keep it so data is
    // never destroyed because of a parsing bug, and let validation surface it.
    return Number.isNaN(timestamp) || timestamp >= cutoff;
  });
}
