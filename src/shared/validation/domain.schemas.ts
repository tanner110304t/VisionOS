import { z } from 'zod';

/**
 * These schemas are the single source of truth for every shape that crosses a
 * process boundary or is written to disk. Types in `@shared/types` are inferred
 * from them, so a schema change is a compile error at every use site.
 */

export const isoTimestampSchema = z.iso.datetime();

/* ------------------------------------------------------------------ session */

/**
 * `interrupted` is a terminal state for a session that was running when the
 * application stopped without an orderly shutdown. It is a record-keeping
 * state, not an observation about the user.
 */
export const sessionStatusSchema = z.enum(['active', 'paused', 'ended', 'interrupted']);

/** Why a session stopped. Null while it is still running. */
export const sessionClosureReasonSchema = z.enum([
  'user-ended',
  'monitoring-disabled',
  'interrupted-no-clean-shutdown',
]);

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
  closureReason: sessionClosureReasonSchema.nullable(),
});

/**
 * What is actually written to disk for a session. It carries the running
 * counters the rules depend on, plus the moment they were last written.
 *
 * Recovery may never count time after `checkpointedAt`, because nothing is
 * known about what happened between the last checkpoint and the restart.
 */
export const persistedSessionSchema = monitoringSessionSchema.extend({
  continuousNearWorkSeconds: z.number().int().nonnegative(),
  longestContinuousNearWorkSeconds: z.number().int().nonnegative(),
  currentIdleRunSeconds: z.number().int().nonnegative(),
  breakCreditedForCurrentIdleRun: z.boolean(),
  checkpointedAt: isoTimestampSchema,
  /**
   * Aggregate blink observations for the session. Counts and durations only —
   * never per-sample values, and nothing from which facial geometry could be
   * reconstructed. Zero when the camera was never enabled.
   */
  blinkCount: z.number().int().nonnegative(),
  /**
   * Seconds during which the detector had a **usable eye signal** — not
   * seconds a face was visible. A face in frame whose reading is rejected
   * (eyes disagreeing, signal unsteady) does not count here.
   */
  validObservationSeconds: z.number().int().nonnegative(),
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
  /**
   * Set once the user has been told that closing the window hides the app to
   * the tray rather than stopping it. Prevents the notice from recurring.
   */
  closeToTrayNoticeShown: z.boolean(),
});

/**
 * A settings update carries only the fields the user changed.
 *
 * `onboardingCompletedAt` and `closeToTrayNoticeShown` are deliberately not
 * updatable here — they record that something was shown to the user, so they
 * are set by the flows that show it and cleared only by deleting all data.
 *
 * `cameraFeaturesEnabled` is now a real, user-controlled preference: blink
 * monitoring exists, so the boundary accepts it being turned on. Enabling it
 * does not by itself open the camera — the operating system still has to grant
 * permission, and the main process only allows the request while this is true.
 */
export const userSettingsUpdateSchema = userSettingsSchema
  .omit({ onboardingCompletedAt: true, closeToTrayNoticeShown: true })
  .partial();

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

export const interventionResponseSchema = z.enum([
  'pending',
  'completed',
  'dismissed',
  'snoozed',
  'expired',
]);

/**
 * Why a suggestion fired, as a machine-readable code alongside the sentence
 * shown to the user. Recorded so intervention history can be reviewed without
 * re-parsing prose.
 */
export const interventionTriggerSchema = z.enum([
  'continuous-near-work',
  'low-blink-activity',
  'long-time-since-blink',
]);

/**
 * Whether the desktop notification for this suggestion actually went out.
 * Deliberately separate from `response`: a delivered notification says nothing
 * about whether the user did anything, and an undelivered one must not hide the
 * suggestion.
 */
export const notificationStatusSchema = z.enum([
  'not-attempted',
  'delivered',
  'unsupported',
  'failed',
]);

export const interventionSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  type: interventionTypeSchema,
  reason: z.string().min(1),
  trigger: interventionTriggerSchema,
  suggestedDurationSeconds: z.number().int().positive(),
  deliveredAt: isoTimestampSchema,
  respondedAt: isoTimestampSchema.nullable(),
  response: interventionResponseSchema,
  notificationStatus: notificationStatusSchema,
  /** Set when the user snoozes; the suggestion may return after this. */
  snoozedUntil: isoTimestampSchema.nullable(),
  postInterventionRating: z.number().int().min(0).max(10).nullable(),
});

export const interventionResponseInputSchema = z.object({
  interventionId: z.string().min(1),
  response: z.enum(['completed', 'dismissed', 'snoozed']),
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
