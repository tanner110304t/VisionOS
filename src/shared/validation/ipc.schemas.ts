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

export const appSnapshotSchema = z.object({
  appVersion: z.string().min(1),
  platform: z.string().min(1),
  isDevelopment: z.boolean(),
  mockSensorsEnabled: z.boolean(),
  cameraFeaturesAvailable: z.literal(false),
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
