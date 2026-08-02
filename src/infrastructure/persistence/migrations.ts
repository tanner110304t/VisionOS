import type { PersistedState, V1Document } from '@shared/types/domain';
import { err, ok, type Result } from '@shared/types/result';
import {
  CURRENT_SCHEMA_VERSION,
  documentEnvelopeSchema,
  v1DocumentSchema,
  v2DocumentSchema,
  v3DocumentSchema,
  v4DocumentSchema,
  v5DocumentSchema,
  v6DocumentSchema,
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

/**
 * Version 4 repairs a contradiction version 3 allowed: nothing ever set
 * `cameraEnabled` or `mode`, so a session could hold positive blink aggregates
 * while claiming it never used the camera.
 *
 * The repair is deliberately one-directional. Positive aggregates are proof
 * that frames were processed, so those records are corrected. A record with no
 * observations proves nothing either way — the camera may have been off, or on
 * but never producing a usable signal — so it is left as it is rather than
 * guessed at. Inventing camera use for a zero-observation session would replace
 * one false record with a different false record.
 */
function migrateV3ToV4(document: unknown): Result<unknown> {
  const parsed = parseWith(v3DocumentSchema, document);
  if (!parsed.ok) {
    return err(`Stored data is not a readable version 3 document: ${parsed.error}`);
  }
  const source = parsed.value;

  return ok({
    schemaVersion: 4,
    settings: source.settings,
    sessions: source.sessions.map((session) => {
      // Blink totals or usable observation time could only have come from the
      // camera, so those sessions did use it whatever the record claims.
      const observedCamera = session.blinkCount > 0 || session.validObservationSeconds > 0;
      if (observedCamera) {
        return { ...session, cameraEnabled: true, mode: 'activity-and-camera' as const };
      }

      // No observations, so there is no evidence the camera was ever opened.
      //
      // Before version 4, `cameraEnabled` meant "the preference was on when
      // this session started", which is a different claim and not one the
      // record can support — the camera may have been refused, missing, or
      // busy. Under the version 4 meaning the honest value is false, so a
      // record left saying true is corrected downward rather than believed.
      // This never removes a proven fact; it removes an unproven one.
      return { ...session, cameraEnabled: false, mode: 'activity-only' as const };
    }),
    interventions: source.interventions,
    checkIns: source.checkIns,
  });
}

/**
 * Version 5 adds the interruption controls: quiet hours and the hourly ceiling
 * on suggestions.
 *
 * Every existing user gets the defaults, and the defaults are the least
 * surprising possible: quiet hours off, because a window nobody chose would
 * silence the product at a time they cannot account for. The hourly ceiling is
 * new rather than a relaxation — before version 5 there was no ceiling at all —
 * so applying it to existing users makes the product quieter, never noisier,
 * which is the safe direction for a change they did not ask for.
 */
function migrateV4ToV5(document: unknown, context: MigrationContext): Result<unknown> {
  const parsed = parseWith(v4DocumentSchema, document);
  if (!parsed.ok) {
    return err(`Stored data is not a readable version 4 document: ${parsed.error}`);
  }
  const source = parsed.value;

  return ok({
    schemaVersion: 5,
    settings: {
      ...source.settings,
      quietHoursEnabled: context.defaultSettings.quietHoursEnabled,
      quietHoursStartMinute: context.defaultSettings.quietHoursStartMinute,
      quietHoursEndMinute: context.defaultSettings.quietHoursEndMinute,
      maximumInterventionsPerHour: context.defaultSettings.maximumInterventionsPerHour,
    },
    sessions: source.sessions,
    // Every suggestion before version 5 came from the product's own timing
    // rules, so `automatic` is a fact about them rather than a default. The two
    // outcome axes are null because they were never asked — which is what null
    // means here, and is different from the user having said "no change".
    interventions: source.interventions.map((intervention) => ({
      ...intervention,
      origin: 'automatic' as const,
      perceivedRelief: null,
      wasDisruptive: null,
    })),
    checkIns: source.checkIns,
  });
}

/**
 * Version 6 adds local outcome tracking and pilot export.
 *
 * Every fill here is the honest value rather than a convenient one. The
 * participant code stays null: it is generated on first export, and minting one
 * during a migration would create an identifier for a user who has not asked to
 * export anything. The exposure band stays null because nobody has been asked.
 * Outcome prompts default on, matching a fresh installation — the question is
 * the only route this product has to knowing whether it helps, and it is one
 * toggle away in Settings.
 *
 * Existing check-ins become `ad-hoc`, which is what all of them were: the
 * baseline and end-of-day flows did not exist when they were written.
 */
function migrateV5ToV6(document: unknown, context: MigrationContext): Result<unknown> {
  const parsed = parseWith(v5DocumentSchema, document);
  if (!parsed.ok) {
    return err(`Stored data is not a readable version 5 document: ${parsed.error}`);
  }
  const source = parsed.value;

  return ok({
    schemaVersion: 6,
    settings: {
      ...source.settings,
      pilotParticipantCode: null,
      dailyScreenExposureBand: null,
      outcomePromptsEnabled: context.defaultSettings.outcomePromptsEnabled,
    },
    sessions: source.sessions,
    interventions: source.interventions,
    checkIns: source.checkIns.map((checkIn) => ({ ...checkIn, kind: 'ad-hoc' as const })),
  });
}

const MIGRATIONS: MigrationStep[] = [
  { from: 1, to: 2, migrate: migrateV1ToV2 },
  { from: 2, to: 3, migrate: migrateV2ToV3 },
  { from: 3, to: 4, migrate: migrateV3ToV4 },
  { from: 4, to: 5, migrate: migrateV4ToV5 },
  { from: 5, to: 6, migrate: migrateV5ToV6 },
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

  const final = parseWith(v6DocumentSchema, current);
  if (!final.ok) {
    return err(`Stored data is not valid after migration: ${final.error}`);
  }

  const { schemaVersion: _schemaVersion, ...state } = final.value;
  return ok({ state, migrated: appliedSteps.length > 0, appliedSteps });
}
