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
 * How a session was actually observed, as a historical fact.
 *
 * `activity-only` — the camera pipeline never successfully processed a frame
 * during this session, whatever the user's preference was at the time.
 * `activity-and-camera` — it did, at least once.
 *
 * This is deliberately *not* the user's current preference and *not* the live
 * pipeline state. A session that ran with the camera stays
 * `activity-and-camera` for ever, even after the user turns the camera off.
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
  /**
   * Whether the camera pipeline successfully processed at least one frame
   * during this session. Historical and monotonic: once true, it stays true.
   *
   * It is **not** the user's preference (`settings.cameraFeaturesEnabled`) and
   * **not** the live pipeline state (`cameraState`). Enabling the preference,
   * or an attempt that failed on permission or a missing device, does not set
   * it. Only proven capture does.
   */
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

/**
 * Self-reported daily screen exposure, in bands.
 *
 * Context for a pilot analysis, not an input to any rule. Nothing in the
 * product reads it to decide anything, and it is never shown back to the user
 * as an assessment.
 */
export const screenExposureBandSchema = z.enum([
  'under-4-hours',
  'four-to-six-hours',
  'six-to-nine-hours',
  'over-nine-hours',
]);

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
  /* ------------------------------------------------- interruption controls */
  /**
   * A window during which nothing is suggested at all.
   *
   * Separate from turning monitoring off: the session keeps running and the
   * history keeps accumulating, the product simply does not speak. Someone
   * working late does not want to stop being measured, they want to stop being
   * interrupted, and collapsing those into one switch forces a choice neither
   * of them asked for.
   */
  quietHoursEnabled: z.boolean(),
  /** Minutes past local midnight. A window may cross midnight. */
  quietHoursStartMinute: z.number().int().min(0).max(1439),
  quietHoursEndMinute: z.number().int().min(0).max(1439),
  /**
   * Hard ceiling on interruptions per hour, applied before any signal is
   * considered.
   *
   * The one limit that cannot be argued out of by the detector. Every other
   * rule asks "is this worth saying?"; this one asks "has enough been said
   * already?", and a product that interrupts knowledge work needs the second
   * question to have a fixed answer the user sets.
   */
  maximumInterventionsPerHour: z.number().int().min(1).max(12),
  /* --------------------------------------------------- pilot participation */
  /**
   * A locally generated code identifying this installation's exported records,
   * or null until the user first exports something.
   *
   * Generated on this machine from random bytes. It deliberately contains no
   * name, address, device name, account, hardware identifier, or file path, so
   * an exported file can be handed to someone without handing over who produced
   * it. It exists so that two exports from the same installation can be
   * recognised as the same participant — which is the whole of what a pilot
   * needs and the whole of what this is for.
   */
  pilotParticipantCode: z.string().min(1).nullable(),
  /**
   * Roughly how long the user spends on screens on a normal day.
   *
   * A band rather than a number because nobody knows their own screen time to
   * the hour, and asking for one would produce a precise-looking value that is
   * a guess. Optional; null means not answered, which is different from a low
   * answer and is never treated as one.
   */
  dailyScreenExposureBand: screenExposureBandSchema.nullable(),
  /**
   * Whether to ask how a completed recovery went.
   *
   * On by default and switchable off, because the question is the only route
   * this product has to knowing whether it helps anyone — and also an
   * interruption at the end of an interruption, which is a reasonable thing to
   * refuse.
   */
  outcomePromptsEnabled: z.boolean(),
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
  .omit({
    onboardingCompletedAt: true,
    closeToTrayNoticeShown: true,
    // Generated in the main process from random bytes. A renderer that could
    // set it could also set it to something identifying, or to a value shared
    // with another installation, which would quietly destroy the only property
    // the code has.
    pilotParticipantCode: true,
  })
  .partial();

/* ------------------------------------------------------------- symptom data */

const symptomScaleSchema = z.number().int().min(0).max(10);

/**
 * Why a check-in was recorded. The same five questions serve all three, so
 * there is one record type rather than three parallel ones — but a pilot
 * analysis has to be able to tell a starting point from a daily reading, and a
 * daily reading from something the user typed because they felt bad at 3pm.
 *
 * `baseline`    — the first one, recorded during setup.
 * `end-of-day`  — the optional daily wrap-up.
 * `ad-hoc`      — the user opened the screen and filled it in.
 */
export const checkInKindSchema = z.enum(['baseline', 'end-of-day', 'ad-hoc']);

export const symptomCheckInInputSchema = z.object({
  overallDiscomfort: symptomScaleSchema,
  dryness: symptomScaleSchema,
  temporaryBlur: symptomScaleSchema,
  focusingDifficulty: symptomScaleSchema,
  headache: symptomScaleSchema,
  optionalNotes: z.string().max(500).nullable(),
  /** Absent means `ad-hoc`, which is what every check-in before this was. */
  kind: checkInKindSchema.optional(),
});

export const symptomCheckInSchema = symptomCheckInInputSchema.omit({ kind: true }).extend({
  id: z.string().min(1),
  recordedAt: isoTimestampSchema,
  sessionId: z.string().min(1).nullable(),
  kind: checkInKindSchema,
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
  /**
   * Fewer closures are being classified as complete than this user's own
   * established share. The blink signal this product now leads with — see
   * `blinkClassification.ts` for why completeness outranks frequency, and for
   * how uncertain the classification deliberately is.
   */
  'blink-completeness-declining',
  /** The user told us they are uncomfortable. */
  'recent-symptom-report',
  /** Recovery has been recommended repeatedly without the pattern settling. */
  'persistent-pattern',
  /** The user asked for a recovery sequence themselves. */
  'user-requested',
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

/** Who initiated a recovery: the product's timing rules, or the user. */
export const interventionOriginSchema = z.enum(['automatic', 'user-requested']);

/**
 * What the user said about how they feel afterwards.
 *
 * Their words about their own experience, stored as given, never combined into
 * a score and never compared to any reference. It is not a measurement of
 * anything and the product does not treat it as one.
 */
export const perceivedReliefSchema = z.enum(['better', 'same', 'worse']);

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
  /**
   * Whether the user asked for this or the product decided to interrupt.
   *
   * Kept apart because the two answer different questions. An automatic
   * suggestion that was completed says something about the timing rules; a
   * rescue the user requested says nothing about them at all, and pooling the
   * two would let a product that interrupts badly look well-timed simply
   * because people keep asking for help.
   */
  origin: interventionOriginSchema,
  /**
   * Whether the user said they felt better afterwards. Null unless asked and
   * answered — never inferred from completion.
   */
  perceivedRelief: perceivedReliefSchema.nullable(),
  /**
   * Whether the user said the interruption was badly timed.
   *
   * A third axis rather than a negative reading of the other two: a suggestion
   * can be completed, provide relief, and still have arrived in the middle of
   * something. That combination is the one most worth knowing about, and a
   * single "did it work" field cannot express it.
   */
  wasDisruptive: z.boolean().nullable(),
});

export const interventionResponseInputSchema = z.object({
  interventionId: z.string().min(1),
  response: z.enum(['completed', 'dismissed', 'snoozed']),
  postInterventionRating: z.number().int().min(0).max(10).nullable(),
  /** Optional; absent means the user was not asked or did not answer. */
  perceivedRelief: perceivedReliefSchema.nullish(),
  wasDisruptive: z.boolean().nullish(),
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
