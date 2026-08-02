import type { z } from 'zod';
import type {
  appSnapshotSchema,
  blinkMetricsSchema,
  blinkObservationInputSchema,
  cameraStateSchema,
  thresholdConfigSchema,
} from '@shared/validation/ipc.schemas';
import type {
  InterventionResponseInput,
  SymptomCheckInInput,
  UserSettingsUpdate,
} from '@shared/types/domain';
import type { Result } from '@shared/types/result';

export type ThresholdConfig = z.infer<typeof thresholdConfigSchema>;
export type CameraState = z.infer<typeof cameraStateSchema>;
export type BlinkMetrics = z.infer<typeof blinkMetricsSchema>;

/**
 * What the renderer reports from the camera pipeline. Numbers only — the
 * contract has no field capable of carrying an image or a landmark.
 */
export type BlinkObservationInput = z.infer<typeof blinkObservationInputSchema>;

/**
 * The complete state the renderer is allowed to see. The main process owns all
 * state and pushes a whole snapshot on change; the renderer never mutates it
 * locally. This keeps the renderer a pure view and avoids a state library.
 */
export type AppSnapshot = z.infer<typeof appSnapshotSchema>;

/**
 * Every channel is explicitly enumerated. The preload bridge exposes one
 * function per channel and nothing generic, so the renderer cannot reach an
 * arbitrary IPC channel, the file system, or the shell.
 */
export const IpcChannel = {
  GetSnapshot: 'app:get-snapshot',
  CompleteOnboarding: 'app:complete-onboarding',
  SessionStart: 'session:start',
  SessionPause: 'session:pause',
  SessionResume: 'session:resume',
  SessionEnd: 'session:end',
  SettingsUpdate: 'settings:update',
  CheckInSubmit: 'check-in:submit',
  InterventionRespond: 'intervention:respond',
  DataDeleteAll: 'data:delete-all',
  /** Renderer → main: aggregate blink observations from the camera pipeline. */
  BlinkObservation: 'camera:blink-observation',
  /** Renderer → main: the camera pipeline's state changed. */
  CameraStateChanged: 'camera:state-changed',
  /** Renderer → main: the user asked for a recovery break themselves. */
  RescueRequest: 'recovery:rescue-request',
  /** Renderer → main: send a test desktop notification. */
  NotificationTest: 'notification:test',
  SnapshotChanged: 'app:snapshot-changed',
  NavigateRequested: 'app:navigate-requested',
  /** Main → renderer: open a specific intervention, e.g. from a notification. */
  InterventionFocusRequested: 'app:intervention-focus-requested',
} as const;

export type IpcChannelName = (typeof IpcChannel)[keyof typeof IpcChannel];

/** Routes the tray can ask the renderer to open. */
export type NavigationTarget = 'dashboard' | 'settings' | 'check-in';

/**
 * Handlers never throw across the boundary; they resolve to a tagged result so
 * the renderer can show a real message instead of an unhandled rejection.
 */
export type IpcResult<T> = Result<T>;

/** The exact surface exposed on `window.visionWorkload`. */
export interface VisionWorkloadApi {
  getSnapshot(): Promise<IpcResult<AppSnapshot>>;
  completeOnboarding(): Promise<IpcResult<AppSnapshot>>;
  startSession(): Promise<IpcResult<AppSnapshot>>;
  pauseSession(): Promise<IpcResult<AppSnapshot>>;
  resumeSession(): Promise<IpcResult<AppSnapshot>>;
  endSession(): Promise<IpcResult<AppSnapshot>>;
  updateSettings(update: UserSettingsUpdate): Promise<IpcResult<AppSnapshot>>;
  submitCheckIn(input: SymptomCheckInInput): Promise<IpcResult<AppSnapshot>>;
  respondToIntervention(input: InterventionResponseInput): Promise<IpcResult<AppSnapshot>>;
  deleteAllData(): Promise<IpcResult<AppSnapshot>>;
  reportBlinkObservation(input: BlinkObservationInput): Promise<IpcResult<AppSnapshot>>;
  reportCameraState(state: CameraState): Promise<IpcResult<AppSnapshot>>;
  sendTestNotification(): Promise<IpcResult<AppSnapshot>>;
  /** The user asked for a recovery break themselves. */
  requestRescue(): Promise<IpcResult<AppSnapshot>>;
  onSnapshotChanged(listener: (snapshot: AppSnapshot) => void): () => void;
  onNavigateRequested(listener: (target: NavigationTarget) => void): () => void;
  onInterventionFocusRequested(listener: (interventionId: string) => void): () => void;
}
