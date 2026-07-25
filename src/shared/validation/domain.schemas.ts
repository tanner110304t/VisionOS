import { z } from 'zod';

/**
 * These schemas are the single source of truth for every shape that crosses a
 * process boundary or is written to disk. Types in `@shared/types` are inferred
 * from them, so a schema change is a compile error at every use site.
 */

export const isoTimestampSchema = z.iso.datetime();

/* ------------------------------------------------------------------ session */

export const sessionStatusSchema = z.enum(['active', 'paused', 'ended']);

/**
 * `activity-only` is the sole mode implemented today. `activity-and-camera`
 * exists in the contract so stored sessions remain readable once optional
 * camera features ship; nothing produces it yet.
 */
export const sessionModeSchema = z.enum(['activity-only', 'activity-and-camera']);

export const monitoringSessionSchema = z.object({
  id: z.string().min(1),
  startedAt: isoTimestampSchema,
  endedAt: isoTimestampSchema.nullable(),
  status: sessionStatusSchema,
  activeDurationSeconds: z.number().int().nonnegative(),
  idleDurationSeconds: z.number().int().nonnegative(),
  meaningfulBreakCount: z.number().int().nonnegative(),
  cameraEnabled: z.boolean(),
  mode: sessionModeSchema,
});

/* ----------------------------------------------------------------- settings */

export const interventionModeSchema = z.enum(['passive', 'assist']);
export const interventionIntensitySchema = z.enum(['minimal', 'standard', 'frequent']);
export const workingDistanceSchema = z.enum(['closer', 'typical', 'farther']);
export const dataRetentionSchema = z.enum(['session-only', 'thirty-days', 'keep-until-deleted']);

export const userSettingsSchema = z.object({
  monitoringEnabled: z.boolean(),
  cameraFeaturesEnabled: z.boolean(),
  launchAtStartup: z.boolean(),
  notificationsEnabled: z.boolean(),
  interventionMode: interventionModeSchema,
  interventionIntensity: interventionIntensitySchema,
  preferredWorkingDistance: workingDistanceSchema,
  dataRetentionPreference: dataRetentionSchema,
  onboardingCompletedAt: isoTimestampSchema.nullable(),
});

/**
 * A settings update carries only the fields the user changed.
 *
 * `onboardingCompletedAt` is deliberately not updatable here — it records that
 * the boundaries were shown, so it is set by completing onboarding and cleared
 * only by deleting all data.
 *
 * Camera features are not implemented. Accepting `cameraFeaturesEnabled: true`
 * would let the UI advertise a capability that does not exist, so the boundary
 * rejects it rather than silently ignoring it.
 */
export const userSettingsUpdateSchema = userSettingsSchema
  .omit({ onboardingCompletedAt: true })
  .partial()
  .refine((update) => update.cameraFeaturesEnabled !== true, {
    message: 'Camera features are not available in this version.',
    path: ['cameraFeaturesEnabled'],
  });

/* ------------------------------------------------------------- symptom data */

const symptomScaleSchema = z.number().int().min(0).max(10);

export const symptomCheckInInputSchema = z.object({
  overallDiscomfort: symptomScaleSchema,
  dryness: symptomScaleSchema,
  temporaryBlur: symptomScaleSchema,
  focusingDifficulty: symptomScaleSchema,
  headache: symptomScaleSchema,
  optionalNotes: z.string().max(500).nullable(),
});

export const symptomCheckInSchema = symptomCheckInInputSchema.extend({
  id: z.string().min(1),
  recordedAt: isoTimestampSchema,
  sessionId: z.string().min(1).nullable(),
});

/* ------------------------------------------------------------ load statuses */

export const loadStateSchema = z.enum(['unavailable', 'low', 'moderate', 'elevated']);
export const loadCategorySchema = z.enum(['blink', 'near-work', 'ergonomic']);

/**
 * `confidence` describes how much the *available inputs* support the state, not
 * clinical certainty. It is null whenever the state is `unavailable`.
 */
export const loadStatusSchema = z.object({
  category: loadCategorySchema,
  state: loadStateSchema,
  confidence: z.number().min(0).max(1).nullable(),
  explanation: z.string().min(1),
  contributingSignals: z.array(z.string()),
  isSimulated: z.boolean(),
  updatedAt: isoTimestampSchema,
});

/* ----------------------------------------------------------- interventions */

export const interventionTypeSchema = z.enum([
  'voluntary-blink-reset',
  'distance-viewing-reset',
  'short-movement-break',
  'viewing-distance-correction',
  'posture-reset',
  'display-legibility-suggestion',
]);

export const interventionResponseSchema = z.enum(['pending', 'completed', 'dismissed', 'expired']);

export const interventionSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  type: interventionTypeSchema,
  reason: z.string().min(1),
  suggestedDurationSeconds: z.number().int().positive(),
  deliveredAt: isoTimestampSchema,
  respondedAt: isoTimestampSchema.nullable(),
  response: interventionResponseSchema,
  postInterventionRating: z.number().int().min(0).max(10).nullable(),
});

export const interventionResponseInputSchema = z.object({
  interventionId: z.string().min(1),
  response: z.enum(['completed', 'dismissed']),
  postInterventionRating: z.number().int().min(0).max(10).nullable(),
});

/* --------------------------------------------------------------- summaries */

export const sessionSummarySchema = z.object({
  session: monitoringSessionSchema,
  interventionsDelivered: z.number().int().nonnegative(),
  interventionsCompleted: z.number().int().nonnegative(),
  interventionsDismissed: z.number().int().nonnegative(),
  checkInCount: z.number().int().nonnegative(),
  longestContinuousNearWorkSeconds: z.number().int().nonnegative(),
});
