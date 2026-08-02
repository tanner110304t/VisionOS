import { z } from 'zod';
import {
  interventionSchema,
  interventionTypeSchema,
  isoTimestampSchema,
  persistedSessionSchema,
  symptomCheckInSchema,
  userSettingsSchema,
} from '@shared/validation/domain.schemas';

/**
 * Everything the application persists lives in a single versioned document.
 *
 * One document means one file, and one file means a write is genuinely atomic:
 * the temp-file-and-rename below cannot leave records in different files
 * disagreeing with each other. Splitting these across files would require
 * pretending that several independent writes are a transaction, which they
 * are not.
 */

/** Bump when the on-disk shape changes, and add a migration for it. */
export const CURRENT_SCHEMA_VERSION = 6;

/**
 * The check-in shape as it stood through version 5, frozen here.
 *
 * Version 6 adds `kind`, which distinguishes a starting point from a daily
 * reading from something typed mid-afternoon. Every check-in written before
 * version 6 lacks the field entirely, so the older document schemas keep the
 * older shape and the migration fills it in.
 */
export const preV6CheckInSchema = symptomCheckInSchema.omit({ kind: true });

/**
 * The settings shape as it stood through version 5.
 *
 * Version 6 adds the three pilot-participation fields. None of them changes
 * how anything already stored is interpreted.
 */
export const preV6SettingsSchema = userSettingsSchema.omit({
  pilotParticipantCode: true,
  dailyScreenExposureBand: true,
  outcomePromptsEnabled: true,
});

/**
 * The settings shape as it stood through version 4, frozen here.
 *
 * Older documents have to keep parsing so they can be migrated, and they cannot
 * contain fields that did not exist when they were written. Pinning the old
 * shape is what lets `userSettingsSchema` gain required fields without making
 * every stored document from before today unreadable — which would present to
 * the user as total data loss, not as a schema change.
 */
/**
 * The intervention shape as it stood through version 4.
 *
 * Same reasoning as the settings freeze below: version 5 adds the three outcome
 * axes, and a version 4 document cannot contain fields that did not exist when
 * it was written.
 */
export const preV5InterventionSchema = interventionSchema.omit({
  origin: true,
  perceivedRelief: true,
  wasDisruptive: true,
});

/*
 * Derived from the version 5 shape rather than from `userSettingsSchema`, so
 * that a field added in version 6 does not silently reappear in the version 4
 * document schema and make every genuine version 4 file unreadable.
 */
export const preV5SettingsSchema = preV6SettingsSchema.omit({
  quietHoursEnabled: true,
  quietHoursStartMinute: true,
  quietHoursEndMinute: true,
  maximumInterventionsPerHour: true,
});

/**
 * The intervention shape used by versions 1 and 2, before blink monitoring
 * added a trigger code, a notification status, and snoozing.
 */
export const legacyInterventionSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  type: interventionTypeSchema,
  reason: z.string().min(1),
  suggestedDurationSeconds: z.number().int().positive(),
  deliveredAt: isoTimestampSchema,
  respondedAt: isoTimestampSchema.nullable(),
  response: z.enum(['pending', 'completed', 'dismissed', 'expired']),
  postInterventionRating: z.number().int().min(0).max(10).nullable(),
});

/* --------------------------------------------------------------- version 1 */

/**
 * Version 1 is the original four-file layout, which carried no version marker.
 * It is assembled into this shape by the repository so the same migration
 * chain handles it. Sessions had no running counters and no closure reason.
 */
export const v1SessionSchema = z.object({
  id: z.string().min(1),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  status: z.enum(['active', 'paused', 'ended']),
  activeDurationSeconds: z.number().int().nonnegative(),
  idleDurationSeconds: z.number().int().nonnegative(),
  meaningfulBreakCount: z.number().int().nonnegative(),
  cameraEnabled: z.boolean(),
  mode: z.enum(['activity-only', 'activity-and-camera']),
});

export const v1SettingsSchema = preV5SettingsSchema.omit({ closeToTrayNoticeShown: true });

export const v1DocumentSchema = z.object({
  schemaVersion: z.literal(1),
  settings: v1SettingsSchema.nullable(),
  sessions: z.array(v1SessionSchema),
  interventions: z.array(legacyInterventionSchema),
  checkIns: z.array(preV6CheckInSchema),
});

/* --------------------------------------------------------------- version 2 */

/**
 * Version 2 predates blink monitoring: sessions carried no blink aggregates,
 * interventions had no trigger code, notification status, or snooze, and the
 * camera preference could not be enabled.
 */
export const v2SessionSchema = persistedSessionSchema.omit({
  blinkCount: true,
  validObservationSeconds: true,
});

export const v2DocumentSchema = z.object({
  schemaVersion: z.literal(2),
  settings: preV5SettingsSchema,
  sessions: z.array(v2SessionSchema),
  interventions: z.array(legacyInterventionSchema),
  checkIns: z.array(preV6CheckInSchema),
});

/* --------------------------------------------------------------- version 3 */

/**
 * Version 3 has the same field set as version 4. The difference is a semantic
 * one that version 3 could not enforce: nothing ever set `cameraEnabled` or
 * `mode`, so a v3 session could carry positive blink aggregates while still
 * claiming it never used the camera. Version 4 exists to repair those records.
 */
export const v3DocumentSchema = z.object({
  schemaVersion: z.literal(3),
  settings: preV5SettingsSchema,
  sessions: z.array(persistedSessionSchema),
  interventions: z.array(preV5InterventionSchema),
  checkIns: z.array(preV6CheckInSchema),
});

/* --------------------------------------------------------------- version 4 */

/**
 * A stored session whose two camera fields agree.
 *
 * `cameraEnabled` and `mode` describe the same fact — whether the camera was
 * ever actually used during this session — so a record where they disagree is
 * not a record with a wrong value, it is a record that says two contradictory
 * things at once. There is no correct way to display it and no honest way to
 * pick a winner at read time, so it is refused.
 *
 * The invariant is enforced here rather than on `monitoringSessionSchema`
 * because versions 1 to 3 legitimately contain the contradiction: `cameraEnabled`
 * used to mean "the preference was on when this session started" and `mode` was
 * always `activity-only`. Those documents must still parse, so they can be
 * migrated. It is version 4 onward that has to be consistent.
 *
 * In the running application `markCameraUsed` is the only thing that changes
 * either field and it changes both together, so this asserts an invariant the
 * code already maintains — which is exactly when a schema check is worth having.
 */
export const consistentSessionSchema = persistedSessionSchema.refine(
  (session) => session.cameraEnabled === (session.mode === 'activity-and-camera'),
  {
    message: 'A session cannot record camera use and an activity-only mode at the same time',
    path: ['cameraEnabled'],
  },
);

export const v4DocumentSchema = z.object({
  schemaVersion: z.literal(4),
  settings: preV5SettingsSchema,
  sessions: z.array(consistentSessionSchema),
  interventions: z.array(preV5InterventionSchema),
  checkIns: z.array(preV6CheckInSchema),
});

/* --------------------------------------------------------------- version 5 */

/**
 * Version 5 adds two things: the interruption controls the adaptive engine
 * reads, and the three outcome axes on an intervention.
 *
 * Both are additive fills — no existing field changes meaning, and no session
 * or check-in field moves — so the migration cannot lose or reinterpret
 * anything the user already had. Existing interventions become `automatic`,
 * which is what every suggestion before this version was.
 */
export const v5DocumentSchema = z.object({
  schemaVersion: z.literal(5),
  settings: preV6SettingsSchema,
  sessions: z.array(consistentSessionSchema),
  // Unchanged in version 6, so the current shape is also the version 5 shape.
  interventions: z.array(interventionSchema),
  checkIns: z.array(preV6CheckInSchema),
});

/* --------------------------------------------------------------- version 6 */

/**
 * Version 6 adds local outcome tracking and pilot export.
 *
 * Three settings fields — a locally generated participant code, an optional
 * screen-exposure band, and whether to ask how a recovery went — and one field
 * on a check-in saying which of the three kinds it is.
 *
 * Additive again: nothing already stored changes meaning, and no record is
 * dropped or reinterpreted. A user who never touches the pilot features keeps
 * a document that differs from their version 5 one only by those defaults.
 */
export const v6DocumentSchema = z.object({
  schemaVersion: z.literal(6),
  settings: userSettingsSchema,
  sessions: z.array(consistentSessionSchema),
  interventions: z.array(interventionSchema),
  checkIns: z.array(symptomCheckInSchema),
});

/** The records the application works with, without the version marker. */
export const persistedStateSchema = v6DocumentSchema.omit({ schemaVersion: true });

/**
 * Just enough of any document to read its version before deciding what to do
 * with it. A document whose version is newer than this build understands must
 * be refused rather than guessed at.
 */
export const documentEnvelopeSchema = z.object({
  schemaVersion: z.number().int().positive(),
});
