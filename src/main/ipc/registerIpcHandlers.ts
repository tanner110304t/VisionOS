import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { IpcChannel, type AppSnapshot, type IpcResult } from '@shared/contracts/ipc';
import { err } from '@shared/types/result';
import type { MonitoringService } from '@core/sessions/monitoringService';
import type { Logger } from '@infrastructure/logging/logger';

export interface IpcRegistrationOptions {
  service: MonitoringService;
  logger: Logger;
  /** Used to reject messages that did not come from our own window. */
  getMainWindow: () => BrowserWindow | null;
}

type Handler = (payload: unknown) => Promise<IpcResult<AppSnapshot>>;

/**
 * Registers one handler per channel. Three rules apply to all of them:
 *
 * 1. The sender must be our own window, so a stray renderer cannot drive state.
 * 2. Payloads are validated inside the service before touching any state.
 * 3. Nothing throws across the boundary; failures come back as a tagged result.
 */
export function registerIpcHandlers(options: IpcRegistrationOptions): () => void {
  const { service, logger } = options;

  const senderIsTrusted = (event: IpcMainInvokeEvent): boolean => {
    const window = options.getMainWindow();
    return window !== null && event.sender.id === window.webContents.id;
  };

  const handlers: Record<string, Handler> = {
    [IpcChannel.GetSnapshot]: () => Promise.resolve({ ok: true, value: service.buildSnapshot() }),
    [IpcChannel.CompleteOnboarding]: () => service.completeOnboarding(),
    [IpcChannel.SessionStart]: () => service.start(),
    [IpcChannel.SessionPause]: () => service.pause(),
    [IpcChannel.SessionResume]: () => service.resume(),
    [IpcChannel.SessionEnd]: () => service.end(),
    [IpcChannel.SettingsUpdate]: (payload) => service.updateSettings(payload),
    [IpcChannel.CheckInSubmit]: (payload) => service.submitCheckIn(payload),
    [IpcChannel.InterventionRespond]: (payload) => service.respondToIntervention(payload),
    [IpcChannel.DataDeleteAll]: () => service.deleteAllData(),
    [IpcChannel.BlinkObservation]: (payload) => service.reportBlinkObservation(payload),
    [IpcChannel.CameraStateChanged]: (payload) => service.reportCameraState(payload),
    [IpcChannel.NotificationTest]: () => service.sendTestNotification(),
    [IpcChannel.RescueRequest]: () => service.requestRescue(),
  };

  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, payload: unknown) => {
      if (!senderIsTrusted(event)) {
        logger.warn(`Rejected an IPC message on ${channel} from an unrecognised sender`);
        return err('This request did not come from the application window.');
      }
      try {
        return await handler(payload);
      } catch (error) {
        // An exception here is a defect, not an expected failure. It is logged
        // and reported rather than crashing the main process.
        logger.error(`Unhandled failure while handling ${channel}`, error);
        return err('Something went wrong handling that request.');
      }
    });
  }

  return () => {
    for (const channel of Object.keys(handlers)) {
      ipcMain.removeHandler(channel);
    }
  };
}
