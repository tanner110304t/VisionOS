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
  'no-face',
  'poor-signal',
  'tracking',
]);

/**
 * The complete set of values the renderer is allowed to report from the camera
 * pipeline. Counts and durations only — there is deliberately no field here
 * that could carry an image, a landmark array, or any per-sample value.
 */
export const blinkObservationInputSchema = z.object({
  /** Completed blinks since the previous report. */
  blinkDelta: z.number().int().nonnegative().max(1000),
  /** Milliseconds of usable face signal since the previous report. */
  validObservationMs: z.number().int().nonnegative().max(60_000),
  /** Milliseconds of wall clock the report covers. */
  elapsedMs: z.number().int().nonnegative().max(60_000),
  cameraState: cameraStateSchema,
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
});

export const appSnapshotSchema = z.object({
  appVersion: z.string().min(1),
  platform: z.string().min(1),
  isDevelopment: z.boolean(),
  mockSensorsEnabled: z.boolean(),
  /** True now that a local blink pipeline exists and its assets are present. */
  cameraFeaturesAvailable: z.boolean(),
  cameraState: cameraStateSchema,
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
