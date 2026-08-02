import type { z } from 'zod';
import type {
  persistedStateSchema,
  v1DocumentSchema,
  v2DocumentSchema,
} from '@shared/validation/persistence.schemas';
import type {
  checkInKindSchema,
  dataRetentionSchema,
  screenExposureBandSchema,
  persistedSessionSchema,
  sessionClosureReasonSchema,
  interventionModeSchema,
  interventionIntensitySchema,
  interventionResponseInputSchema,
  interventionResponseSchema,
  interventionSchema,
  interventionTriggerSchema,
  interventionTypeSchema,
  notificationStatusSchema,
  interventionOriginSchema,
  perceivedReliefSchema,
  loadCategorySchema,
  loadStateSchema,
  loadStatusSchema,
  monitoringSessionSchema,
  sessionModeSchema,
  sessionStatusSchema,
  sessionSummarySchema,
  symptomCheckInInputSchema,
  symptomCheckInSchema,
  userSettingsSchema,
  userSettingsUpdateSchema,
  workingDistanceSchema,
} from '@shared/validation/domain.schemas';

export type SessionStatus = z.infer<typeof sessionStatusSchema>;
export type SessionClosureReason = z.infer<typeof sessionClosureReasonSchema>;
export type SessionMode = z.infer<typeof sessionModeSchema>;
export type MonitoringSession = z.infer<typeof monitoringSessionSchema>;
export type PersistedSession = z.infer<typeof persistedSessionSchema>;

/** The complete set of records held on disk, without the version marker. */
export type PersistedState = z.infer<typeof persistedStateSchema>;
export type V1Document = z.infer<typeof v1DocumentSchema>;
export type V2Document = z.infer<typeof v2DocumentSchema>;

export type InterventionMode = z.infer<typeof interventionModeSchema>;
export type InterventionIntensity = z.infer<typeof interventionIntensitySchema>;
export type WorkingDistance = z.infer<typeof workingDistanceSchema>;
export type DataRetentionPreference = z.infer<typeof dataRetentionSchema>;
export type ScreenExposureBand = z.infer<typeof screenExposureBandSchema>;
export type UserSettings = z.infer<typeof userSettingsSchema>;
export type UserSettingsUpdate = z.infer<typeof userSettingsUpdateSchema>;

export type CheckInKind = z.infer<typeof checkInKindSchema>;
export type SymptomCheckInInput = z.infer<typeof symptomCheckInInputSchema>;
export type SymptomCheckIn = z.infer<typeof symptomCheckInSchema>;

export type LoadState = z.infer<typeof loadStateSchema>;
export type LoadCategory = z.infer<typeof loadCategorySchema>;
export type LoadStatus = z.infer<typeof loadStatusSchema>;

/**
 * The three load categories are modelled separately and deliberately never
 * combined into a single composite number. See `docs/product-boundaries.md`.
 */
export type BlinkLoadStatus = LoadStatus & { category: 'blink' };
export type NearWorkLoadStatus = LoadStatus & { category: 'near-work' };
export type ErgonomicLoadStatus = LoadStatus & { category: 'ergonomic' };

export interface LoadStatuses {
  blink: BlinkLoadStatus;
  nearWork: NearWorkLoadStatus;
  ergonomic: ErgonomicLoadStatus;
}

export type InterventionType = z.infer<typeof interventionTypeSchema>;
export type InterventionResponse = z.infer<typeof interventionResponseSchema>;
export type InterventionTrigger = z.infer<typeof interventionTriggerSchema>;
export type NotificationStatus = z.infer<typeof notificationStatusSchema>;
export type InterventionOrigin = z.infer<typeof interventionOriginSchema>;
export type PerceivedRelief = z.infer<typeof perceivedReliefSchema>;
export type Intervention = z.infer<typeof interventionSchema>;
export type InterventionResponseInput = z.infer<typeof interventionResponseInputSchema>;

export type SessionSummary = z.infer<typeof sessionSummarySchema>;
