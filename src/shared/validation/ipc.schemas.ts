import { z } from 'zod';
import {
  interventionSchema,
  isoTimestampSchema,
  loadStatusSchema,
  monitoringSessionSchema,
  sessionSummarySchema,
  symptomCheckInSchema,
  userSettingsSchema,
} from '@shared/validation/domain.schemas';

/** Thresholds are surfaced to the renderer so the UI can explain the rules it shows. */
export const thresholdConfigSchema = z.object({
  nearWorkModerateAfterSeconds: z.number().int().positive(),
  nearWorkElevatedAfterSeconds: z.number().int().positive(),
  meaningfulBreakSeconds: z.number().int().positive(),
  idleThresholdSeconds: z.number().int().positive(),
  interventionCooldownSeconds: z.number().int().positive(),
  distanceViewingResetSeconds: z.number().int().positive(),
  /** How often a running session's counters are written to disk. */
  sessionCheckpointSeconds: z.number().int().positive(),
});

/**
 * How the camera pipeline is doing. Reported to the user directly, so every
 * failure mode is distinguishable rather than collapsing into "not working".
 */
export const cameraStateSchema = z.enum([
  'disabled',
  'starting',
  'permission-denied',
  'no-camera',
  'camera-busy',
  'model-unavailable',
  'initialisation-failed',
  /**
   * The camera stopped without being asked to — unplugged, seized by another
   * application, or revoked. Distinct from the startup failures above because
   * it happens mid-session and the pipeline retries a bounded number of times.
   */
  'camera-lost',
  /**
   * Released because the machine locked or slept. Distinct from `disabled`
   * because monitoring resumes by itself; telling the user "off" would be
   * wrong, and leaving it on "tracking" would be a lie about a released device.
   */
  'suspended',
  'no-face',
  'poor-signal',
  'tracking',
]);

/** Mirrors `CalibrationStatus`; declared here because it crosses IPC. */
export const calibrationStatusSchema = z.enum([
  'not-started',
  'learning',
  'sufficient',
  'low-confidence',
  'recalibrating',
]);

/**
 * The complete set of values the renderer is allowed to report from the camera
 * pipeline. Counts, durations, and two summary states only — there is
 * deliberately no field here that could carry an image, a landmark array, or
 * any per-sample value.
 */
export const blinkObservationInputSchema = z.object({
  /** Completed blinks since the previous report. */
  blinkDelta: z.number().int().nonnegative().max(1000),
  /** Milliseconds of usable face signal since the previous report. */
  validObservationMs: z.number().int().nonnegative().max(60_000),
  /** Milliseconds of wall clock the report covers. */
  elapsedMs: z.number().int().nonnegative().max(60_000),
  cameraState: cameraStateSchema,
  /**
   * What the detector currently knows about this user's open eye.
   *
   * Sent so the main process can stand camera-derived reasoning down while the
   * baseline is unsettled. Without it the service would have to infer readiness
   * from the camera state, which does not carry it — a face can be tracked
   * perfectly while the baseline behind every reading is still warming up.
   */
  calibration: calibrationStatusSchema,
  /**
   * Experimental share of recent closures classified complete, or null when
   * withheld. Carried for display only; the recovery assessment excludes
   * experimental factors from any decision to interrupt.
   */
  completeBlinkShare: z.number().min(0).max(1).nullable(),
});

/** Live blink figures, rebuilt each snapshot. Never persisted in this shape. */
export const blinkMetricsSchema = z.object({
  sessionBlinkCount: z.number().int().nonnegative(),
  blinksPerMinute: z.number().int().nonnegative().nullable(),
  rateUnavailableReason: z.enum(['insufficient-observation', 'stale', 'no-signal']).nullable(),
  validObservationSeconds: z.number().int().nonnegative(),
  secondsSinceLastBlink: z.number().int().nonnegative().nullable(),
  windowSeconds: z.number().int().positive(),
  stale: z.boolean(),
  /**
   * Ample usable signal and no blinks at all — the one detector failure that
   * otherwise looks identical to a healthy detector watching a still face.
   */
  noBlinksDespiteSignal: z.boolean(),
});

/**
 * Aggregates over the whole stored history, computed in the main process.
 *
 * They are in the snapshot rather than derived in the renderer because the
 * renderer only receives the twenty most recent records of each kind. A trend
 * computed from the tail of a truncated list would be a trend about the
 * truncation, and it would change shape as records aged out.
 */
export const outcomeTallySchema = z.object({
  delivered: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  dismissed: z.number().int().nonnegative(),
  helpful: z.number().int().nonnegative(),
  rated: z.number().int().nonnegative(),
  badlyTimed: z.number().int().nonnegative(),
  timingRated: z.number().int().nonnegative(),
});

export const dailyInsightSchema = z.object({
  date: z.string().min(1),
  workingMinutes: z.number().int().nonnegative(),
  longestStretchMinutes: z.number().int().nonnegative(),
  automaticDelivered: z.number().int().nonnegative(),
  recoveriesCompleted: z.number().int().nonnegative(),
  checkInCount: z.number().int().nonnegative(),
});

export const insightsSummarySchema = z.object({
  windowDays: z.number().int().positive(),
  days: z.array(dailyInsightSchema),
  automatic: outcomeTallySchema,
  rescue: outcomeTallySchema,
  /** Null whenever it cannot be stated honestly; the reason says which case. */
  helpfulRecoveryYield: z.number().min(0).max(1).nullable(),
  yieldUnavailableReason: z.enum(['insufficient-prompts', 'no-answers']).nullable(),
  totalWorkingMinutes: z.number().int().nonnegative(),
  longestStretchMinutes: z.number().int().nonnegative(),
  checkInCount: z.number().int().nonnegative(),
  averageOverallDiscomfort: z.number().min(0).max(10).nullable(),
  hasAnyRecords: z.boolean(),
});

export const appSnapshotSchema = z.object({
  appVersion: z.string().min(1),
  platform: z.string().min(1),
  isDevelopment: z.boolean(),
  mockSensorsEnabled: z.boolean(),
  /** True now that a local blink pipeline exists and its assets are present. */
  cameraFeaturesAvailable: z.boolean(),
  cameraState: cameraStateSchema,
  /**
   * False while the machine is locked, asleep, or the application is quitting.
   * The renderer stops capture when this clears; the main process independently
   * refuses the permission, so neither side is trusted to enforce it alone.
   */
  captureAllowedByLifecycle: z.boolean(),
  blinkMetrics: blinkMetricsSchema,
  thresholds: thresholdConfigSchema,
  settings: userSettingsSchema,
  session: monitoringSessionSchema.nullable(),
  currentSessionElapsedSeconds: z.number().int().nonnegative(),
  loads: z.object({
    blink: loadStatusSchema,
    nearWork: loadStatusSchema,
    ergonomic: loadStatusSchema,
  }),
  pendingIntervention: interventionSchema.nullable(),
  recentInterventions: z.array(interventionSchema),
  recentCheckIns: z.array(symptomCheckInSchema),
  insights: insightsSummarySchema,
  lastSessionSummary: sessionSummarySchema.nullable(),
  /**
   * Set when stored data could not be read and normal writes are blocked. The
   * user is shown this and offered the only safe recovery action.
   */
  storageError: z.string().min(1).nullable(),
  /** Set when a background write failed while the session kept running. */
  storageWarning: z.string().min(1).nullable(),
  generatedAt: isoTimestampSchema,
});

/** Nothing is sent from the renderer for these, but the shape is asserted anyway. */
export const emptyPayloadSchema = z.undefined();
