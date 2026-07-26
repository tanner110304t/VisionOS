import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, session } from 'electron';
import { IpcChannel, type AppSnapshot, type NavigationTarget } from '@shared/contracts/ipc';
import type { Result } from '@shared/types/result';
import { resolveThresholds } from '@shared/config/thresholds';
import { systemClock } from '@core/domain/clock';
import { randomIdFactory } from '@core/domain/identifiers';
import { NearWorkInterventionPolicy } from '@core/interventions/nearWorkInterventionPolicy';
import { MonitoringService } from '@core/sessions/monitoringService';
import { SystemIdleActivityMonitor } from '@infrastructure/activity/systemIdleActivityMonitor';
import { createLogger } from '@infrastructure/logging/logger';
import { JsonLocalRepository } from '@infrastructure/persistence/jsonRepository';
import { ElectronNotificationAdapter } from '@infrastructure/platform/electronNotificationAdapter';
import { registerIpcHandlers } from './ipc/registerIpcHandlers';
import { createTrayController, type TrayController } from './tray';
import { createMainWindow, revealWindow } from './window';

const TICK_INTERVAL_MS = 1_000;

const isDevelopment = !app.isPackaged;
const logger = createLogger('main', isDevelopment ? 'debug' : 'info');

let mainWindow: BrowserWindow | null = null;
let tray: TrayController | null = null;
let tickTimer: NodeJS.Timeout | null = null;
let isQuitting = false;
let shutdownFinished = false;
let lastAppliedLoginItem: boolean | null = null;

/** A second launch focuses the existing window instead of monitoring twice. */
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

const { thresholds, ignoredOverrides } = resolveThresholds({
  isDevelopment,
  environment: process.env,
});

const repository = new JsonLocalRepository(join(app.getPath('userData'), 'data'));
const notifications = new ElectronNotificationAdapter(logger);

const service = new MonitoringService({
  repository,
  clock: systemClock,
  createId: randomIdFactory,
  activityMonitor: new SystemIdleActivityMonitor(logger),
  policy: new NearWorkInterventionPolicy(),
  notifications,
  thresholds,
  environment: {
    appVersion: app.getVersion(),
    platform: process.platform,
    isDevelopment,
    mockSensorsEnabled: process.env.VW_MOCK_SENSORS === '1',
  },
  onChange: (snapshot) => {
    publishSnapshot(snapshot);
  },
});

function resolveIcon(fileName: string): string | null {
  const candidate = join(app.getAppPath(), 'resources', fileName);
  if (existsSync(candidate)) {
    return candidate;
  }
  logger.warn(`Icon ${fileName} was not found; continuing without it`);
  return null;
}

function publishSnapshot(snapshot: AppSnapshot): void {
  tray?.update(snapshot);
  if (mainWindow !== null && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(IpcChannel.SnapshotChanged, snapshot);
  }
  syncLoginItem(snapshot);
  syncTickTimer();
}

/** Keeps the "launch at startup" toggle honest by applying it to the OS. */
function syncLoginItem(snapshot: AppSnapshot): void {
  const desired = snapshot.settings.launchAtStartup;
  if (desired === lastAppliedLoginItem) {
    return;
  }
  try {
    app.setLoginItemSettings({ openAtLogin: desired });
    lastAppliedLoginItem = desired;
  } catch (error) {
    logger.error('Could not update the launch-at-startup setting', error);
  }
}

/** The timer only runs while a session is actually active. */
function syncTickTimer(): void {
  const shouldRun = service.isMonitoringActive() && !isQuitting;
  if (shouldRun && tickTimer === null) {
    tickTimer = setInterval(() => {
      void service.tick().then((result) => {
        if (!result.ok) {
          logger.error(`Session tick failed: ${result.error}`);
        }
      });
    }, TICK_INTERVAL_MS);
  } else if (!shouldRun && tickTimer !== null) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
}

function requestNavigation(target: NavigationTarget): void {
  if (mainWindow !== null && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(IpcChannel.NavigateRequested, target);
  }
}

function openWindow(): void {
  if (mainWindow === null || mainWindow.isDestroyed()) {
    mainWindow = buildWindow();
    return;
  }
  revealWindow(mainWindow);
}

function buildWindow(): BrowserWindow {
  const devServerUrl = process.env.ELECTRON_RENDERER_URL ?? null;
  return createMainWindow({
    preloadPath: join(import.meta.dirname, '../preload/preload.cjs'),
    rendererUrl: devServerUrl,
    rendererFile: join(import.meta.dirname, '../renderer/index.html'),
    iconPath: resolveIcon('icon-256.png'),
    logger,
    isQuitting: () => isQuitting,
    onHiddenToTray: announceHiddenToTray,
  });
}

/**
 * Closing the window is not obviously the same as leaving the app running, so
 * the first time it happens the user is told plainly. The flag is persisted, so
 * this is a one-off explanation rather than a recurring interruption.
 */
function announceHiddenToTray(): void {
  if (service.getSettings().closeToTrayNoticeShown) {
    return;
  }

  notifications.notify({
    title: 'Vision Workload is still running',
    body: 'It is in the system tray. A running session continues until you pause, end it, or quit.',
  });

  void service.markCloseToTrayNoticeShown().then((result) => {
    if (!result.ok) {
      logger.warn(`Could not record that the tray notice was shown: ${result.error}`);
    }
  });
}

/**
 * Locks down what the renderer is permitted to ask the operating system for.
 * Camera, microphone, geolocation and everything else are denied outright: no
 * feature in this version needs them, so a request means something is wrong.
 */
function applyPermissionPolicy(): void {
  const defaultSession = session.defaultSession;

  defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    logger.warn(`Denied a permission request for "${permission}"`);
    callback(false);
  });

  defaultSession.setPermissionCheckHandler((_contents, permission) => {
    logger.warn(`Denied a permission check for "${permission}"`);
    return false;
  });

  // Blocks the renderer from being granted access to a specific USB/HID/serial
  // device even if a permission request were somehow approved.
  defaultSession.setDevicePermissionHandler(() => false);
}

async function bootstrap(): Promise<void> {
  applyPermissionPolicy();

  if (ignoredOverrides.length > 0) {
    logger.warn(`Ignored invalid threshold overrides: ${ignoredOverrides.join(', ')}`);
  }

  const initialized = await service.initialize();
  if (!initialized.ok) {
    // The service has blocked writes so the unreadable file is not overwritten.
    // The window shows the same message and offers the only safe way out.
    logger.error(`Could not load stored data; saving is blocked: ${initialized.error}`);
  }

  mainWindow = buildWindow();

  tray = createTrayController({
    iconPath: resolveIcon('icon-32.png'),
    logger,
    callbacks: {
      onOpen: openWindow,
      onStart: () => {
        void runTrayAction(() => service.start());
      },
      onPause: () => {
        void runTrayAction(() => service.pause());
      },
      onResume: () => {
        void runTrayAction(() => service.resume());
      },
      onEndSession: () => {
        void runTrayAction(() => service.end());
      },
      onOpenCheckIn: () => {
        openWindow();
        requestNavigation('check-in');
      },
      onQuit: () => {
        isQuitting = true;
        app.quit();
      },
    },
  });

  registerIpcHandlers({ service, logger, getMainWindow: () => mainWindow });

  publishSnapshot(service.buildSnapshot());

  if (isDevelopment) {
    logger.debug(
      `Development thresholds in use: near-work moderate after ` +
        `${String(thresholds.nearWorkModerateAfterSeconds)}s, elevated after ` +
        `${String(thresholds.nearWorkElevatedAfterSeconds)}s`,
    );
  }
}

/**
 * Tray actions are legitimately refusable (starting a session while monitoring
 * is off, for example). A refusal is reported and the tray is re-rendered so its
 * menu never disagrees with the real state.
 */
async function runTrayAction(action: () => Promise<Result<AppSnapshot>>): Promise<void> {
  const result = await action();
  if (!result.ok) {
    logger.warn(`Tray action was refused: ${result.error}`);
    publishSnapshot(service.buildSnapshot());
  }
}

app.on('second-instance', openWindow);

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    openWindow();
  }
});

app.on('window-all-closed', () => {
  // The window normally hides to the tray. If there is no tray, closing the
  // window must quit, otherwise the app would be running with no way to reach it.
  if (tray === null) {
    isQuitting = true;
    app.quit();
  }
});

app.on('before-quit', (event) => {
  isQuitting = true;
  if (shutdownFinished) {
    return;
  }
  event.preventDefault();

  if (tickTimer !== null) {
    clearInterval(tickTimer);
    tickTimer = null;
  }

  void service
    .shutdown()
    .then((result) => {
      if (!result.ok) {
        logger.error(`Shutdown did not complete cleanly: ${result.error}`);
      }
    })
    .catch((error: unknown) => {
      logger.error('Shutdown threw unexpectedly', error);
    })
    .finally(() => {
      shutdownFinished = true;
      tray?.destroy();
      tray = null;
      app.quit();
    });
});

app
  .whenReady()
  .then(bootstrap)
  .catch((error: unknown) => {
    logger.error('The application failed to start', error);
    app.quit();
  });
