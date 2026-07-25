import type { z } from 'zod';
import type { appSnapshotSchema, thresholdConfigSchema } from '@shared/validation/ipc.schemas';
import type {
  InterventionResponseInput,
  SymptomCheckInInput,
  UserSettingsUpdate,
} from '@shared/types/domain';
import type { Result } from '@shared/types/result';

export type ThresholdConfig = z.infer<typeof thresholdConfigSchema>;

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
  SnapshotChanged: 'app:snapshot-changed',
  NavigateRequested: 'app:navigate-requested',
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
  onSnapshotChanged(listener: (snapshot: AppSnapshot) => void): () => void;
  onNavigateRequested(listener: (target: NavigationTarget) => void): () => void;
}
