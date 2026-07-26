import type { PersistedState, V1Document } from '@shared/types/domain';
import { err, ok, type Result } from '@shared/types/result';
import {
  CURRENT_SCHEMA_VERSION,
  documentEnvelopeSchema,
  v1DocumentSchema,
  v2DocumentSchema,
  v3DocumentSchema,
} from '@shared/validation/persistence.schemas';
import { parseWith } from '@shared/validation/parse';

/**
 * One migration step. Steps are applied in sequence, and each one validates its
 * input before transforming it, so a malformed document is refused at the
 * earliest version that can detect it rather than part-way through.
 */
interface MigrationContext {
  /** Used where an older version simply had no value for a required field. */
  defaultSettings: PersistedState['settings'];
}

interface MigrationStep {
  from: number;
  to: number;
  migrate(document: unknown, context: MigrationContext): Result<unknown>;
}

/**
 * Version 1 stored no running counters, so a migrated session cannot claim to
 * know its longest uninterrupted stretch. Rather than invent a plausible number
 * from the active duration, it is recorded as zero, which is the honest answer:
 * this was never measured for these sessions.
 */
function migrateV1ToV2(document: unknown, context: MigrationContext): Result<unknown> {
  const parsed = parseWith(v1DocumentSchema, document);
  if (!parsed.ok) {
    return err(`Stored data is not a readable version 1 document: ${parsed.error}`);
  }
  const source: V1Document = parsed.value;

  const sessions = source.sessions.map((session) => ({
    ...session,
    closureReason: session.status === 'ended' ? ('user-ended' as const) : null,
    continuousNearWorkSeconds: 0,
    longestContinuousNearWorkSeconds: 0,
    currentIdleRunSeconds: 0,
    breakCreditedForCurrentIdleRun: false,
    // Nothing is known about activity after the record was last written, so the
    // checkpoint is placed at the session's own last known moment.
    checkpointedAt: session.endedAt ?? session.startedAt,
  }));

  // Version 1 could legitimately have no settings file yet. The defaults are
  // filled in here so the version 2 schema can require them outright.
  const settings =
    source.settings === null
      ? { ...context.defaultSettings }
      : { ...source.settings, closeToTrayNoticeShown: false };

  return ok({
    schemaVersion: 2,
    settings,
    sessions,
    interventions: source.interventions,
    checkIns: source.checkIns,
  });
}

/**
 * Version 3 adds blink aggregates to sessions and a fuller lifecycle to
 * interventions.
 *
 * Existing sessions predate camera monitoring, so their blink aggregates are
 * zero — which is the truth: no blinks were observed, because nothing was
 * observing. Existing interventions are attributed to the only rule that could
 * have produced them, and are marked as having had no notification attempted,
 * because none was.
 */
function migrateV2ToV3(document: unknown): Result<unknown> {
  const parsed = parseWith(v2DocumentSchema, document);
  if (!parsed.ok) {
    return err(`Stored data is not a readable version 2 document: ${parsed.error}`);
  }
  const source = parsed.value;

  return ok({
    schemaVersion: 3,
    settings: source.settings,
    sessions: source.sessions.map((session) => ({
      ...session,
      blinkCount: 0,
      validObservationSeconds: 0,
    })),
    interventions: source.interventions.map((intervention) => ({
      ...intervention,
      trigger: 'continuous-near-work' as const,
      notificationStatus: 'not-attempted' as const,
      snoozedUntil: null,
    })),
    checkIns: source.checkIns,
  });
}

const MIGRATIONS: MigrationStep[] = [
  { from: 1, to: 2, migrate: migrateV1ToV2 },
  { from: 2, to: 3, migrate: migrateV2ToV3 },
];

export interface MigrationOutcome {
  state: PersistedState;
  /** True when the document was upgraded and should be written back. */
  migrated: boolean;
  /** Versions traversed, for logging. Empty when nothing was migrated. */
  appliedSteps: string[];
}

/**
 * Brings any supported stored document up to the current version.
 *
 * A document from a newer build is refused outright: silently downgrading it
 * would mean writing back a version that discards fields this build cannot see.
 */
export function migrateToCurrent(
  document: unknown,
  defaultSettings: PersistedState['settings'],
): Result<MigrationOutcome> {
  const context: MigrationContext = { defaultSettings };

  const envelope = parseWith(documentEnvelopeSchema, document);
  if (!envelope.ok) {
    return err(`Stored data has no readable version marker: ${envelope.error}`);
  }

  let version = envelope.value.schemaVersion;
  if (version > CURRENT_SCHEMA_VERSION) {
    return err(
      `Stored data is version ${String(version)}, but this version of the application ` +
        `only understands up to version ${String(CURRENT_SCHEMA_VERSION)}. ` +
        'Update the application rather than letting it rewrite newer data.',
    );
  }

  let current = document;
  const appliedSteps: string[] = [];

  while (version < CURRENT_SCHEMA_VERSION) {
    const step = MIGRATIONS.find((candidate) => candidate.from === version);
    if (step === undefined) {
      return err(`No migration is defined from stored data version ${String(version)}.`);
    }
    const migrated = step.migrate(current, context);
    if (!migrated.ok) {
      return err(migrated.error);
    }
    current = migrated.value;
    appliedSteps.push(`${String(step.from)}->${String(step.to)}`);
    version = step.to;
  }

  const final = parseWith(v3DocumentSchema, current);
  if (!final.ok) {
    return err(`Stored data is not valid after migration: ${final.error}`);
  }

  const { schemaVersion: _schemaVersion, ...state } = final.value;
  return ok({ state, migrated: appliedSteps.length > 0, appliedSteps });
}
