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
export const CURRENT_SCHEMA_VERSION = 3;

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

export const v1SettingsSchema = userSettingsSchema.omit({ closeToTrayNoticeShown: true });

export const v1DocumentSchema = z.object({
  schemaVersion: z.literal(1),
  settings: v1SettingsSchema.nullable(),
  sessions: z.array(v1SessionSchema),
  interventions: z.array(legacyInterventionSchema),
  checkIns: z.array(symptomCheckInSchema),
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
  settings: userSettingsSchema,
  sessions: z.array(v2SessionSchema),
  interventions: z.array(legacyInterventionSchema),
  checkIns: z.array(symptomCheckInSchema),
});

/* --------------------------------------------------------------- version 3 */

export const v3DocumentSchema = z.object({
  schemaVersion: z.literal(3),
  settings: userSettingsSchema,
  sessions: z.array(persistedSessionSchema),
  interventions: z.array(interventionSchema),
  checkIns: z.array(symptomCheckInSchema),
});

/** The records the application works with, without the version marker. */
export const persistedStateSchema = v3DocumentSchema.omit({ schemaVersion: true });

/**
 * Just enough of any document to read its version before deciding what to do
 * with it. A document whose version is newer than this build understands must
 * be refused rather than guessed at.
 */
export const documentEnvelopeSchema = z.object({
  schemaVersion: z.number().int().positive(),
});
