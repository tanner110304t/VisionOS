import { ipcRenderer } from 'electron';
import {
  IpcChannel,
  type AppSnapshot,
  type BlinkObservationInput,
  type CameraState,
  type IpcResult,
  type NavigationTarget,
  type PilotExportOutcome,
  type VisionWorkloadApi,
} from '@shared/contracts/ipc';
import type {
  InterventionResponseInput,
  SymptomCheckInInput,
  UserSettingsUpdate,
} from '@shared/types/domain';

/**
 * The complete renderer-facing surface. Every function targets one fixed
 * channel; there is deliberately no `invoke(channel, ...)` escape hatch, and no
 * file-system, shell, process, or module access is forwarded.
 *
 * This module must not import anything with a runtime dependency beyond
 * `electron`, because the preload runs sandboxed and cannot resolve packages.
 */

async function invoke<T>(channel: string, payload?: unknown): Promise<IpcResult<T>> {
  try {
    return (await ipcRenderer.invoke(channel, payload)) as IpcResult<T>;
  } catch (error) {
    // The main process answers with a tagged result, so reaching here means the
    // channel itself failed. Reporting it beats leaving the UI silently stuck.
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Could not reach the application core: ${detail}` };
  }
}

function subscribe(channel: string, listener: (value: unknown) => void): () => void {
  const wrapped = (_event: unknown, value: unknown): void => {
    listener(value);
  };
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

export const visionWorkloadApi: VisionWorkloadApi = {
  getSnapshot: () => invoke<AppSnapshot>(IpcChannel.GetSnapshot),
  completeOnboarding: () => invoke<AppSnapshot>(IpcChannel.CompleteOnboarding),
  startSession: () => invoke<AppSnapshot>(IpcChannel.SessionStart),
  pauseSession: () => invoke<AppSnapshot>(IpcChannel.SessionPause),
  resumeSession: () => invoke<AppSnapshot>(IpcChannel.SessionResume),
  endSession: () => invoke<AppSnapshot>(IpcChannel.SessionEnd),
  updateSettings: (update: UserSettingsUpdate) =>
    invoke<AppSnapshot>(IpcChannel.SettingsUpdate, update),
  submitCheckIn: (input: SymptomCheckInInput) =>
    invoke<AppSnapshot>(IpcChannel.CheckInSubmit, input),
  respondToIntervention: (input: InterventionResponseInput) =>
    invoke<AppSnapshot>(IpcChannel.InterventionRespond, input),
  deleteAllData: () => invoke<AppSnapshot>(IpcChannel.DataDeleteAll),
  reportBlinkObservation: (input: BlinkObservationInput) =>
    invoke<AppSnapshot>(IpcChannel.BlinkObservation, input),
  reportCameraState: (state: CameraState) =>
    invoke<AppSnapshot>(IpcChannel.CameraStateChanged, state),
  sendTestNotification: () => invoke<AppSnapshot>(IpcChannel.NotificationTest),
  requestRescue: () => invoke<AppSnapshot>(IpcChannel.RescueRequest),
  exportPilotData: () => invoke<PilotExportOutcome>(IpcChannel.PilotExport),
  // The main process is the only sender on these channels, so the payload is
  // asserted here rather than re-validated in the sandboxed preload.
  onSnapshotChanged: (listener: (snapshot: AppSnapshot) => void) =>
    subscribe(IpcChannel.SnapshotChanged, (value) => {
      listener(value as AppSnapshot);
    }),
  onNavigateRequested: (listener: (target: NavigationTarget) => void) =>
    subscribe(IpcChannel.NavigateRequested, (value) => {
      listener(value as NavigationTarget);
    }),
  onInterventionFocusRequested: (listener: (interventionId: string) => void) =>
    subscribe(IpcChannel.InterventionFocusRequested, (value) => {
      listener(value as string);
    }),
};
