import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, BrowserWindow, protocol, session } from 'electron';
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

/**
 * The renderer is served over a custom scheme in production rather than
 * `file://`.
 *
 * Chromium blocks `fetch()` on `file://`, and the face-landmark runtime fetches
 * its own WASM and model from the application's own origin. Serving over
 * `app://` gives the renderer a real origin so those local requests work, which
 * lets the CSP stay meaningful (`connect-src 'self'`) instead of being widened.
 * No security flag is relaxed: this is registered as standard and secure.
 */
const APP_SCHEME = 'app';

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

const { thresholds, ignoredOverrides } = resolveThresholds({
  isDevelopment,
  environment: process.env,
});

const repository = new JsonLocalRepository(join(app.getPath('userData'), 'data'));

/**
 * True only when the locally bundled model and WASM runtime are actually
 * present. Absent assets mean camera features honestly report themselves as
 * unavailable rather than failing at the moment the user opts in.
 */
const cameraFeaturesAvailable = existsSync(
  join(app.getAppPath(), 'out', 'renderer', 'vision', 'models', 'face_landmarker.task'),
);

const notifications = new ElectronNotificationAdapter({
  logger,
  onActivated: (interventionId) => {
    // Clicking a notification brings the app back and opens the suggestion it
    // referred to, rather than merely raising the window.
    openWindow();
    if (interventionId !== null && mainWindow !== null && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IpcChannel.InterventionFocusRequested, interventionId);
    }
  },
});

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
    cameraFeaturesAvailable,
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
    // In production the renderer is reached over the app:// scheme registered
    // above, so it has an origin that supports fetching its own local assets.
    rendererUrl: devServerUrl ?? `${APP_SCHEME}://-/index.html`,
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
 *
 * Everything is denied by default. The single exception is `media`, and only
 * while the user has camera monitoring switched on. Turning that setting off
 * returns the handler to denying the camera at the Electron layer, so a
 * compromised renderer cannot open it by calling `getUserMedia` directly.
 */
function applyPermissionPolicy(): void {
  const defaultSession = session.defaultSession;

  const cameraAllowed = (): boolean =>
    cameraFeaturesAvailable && service.getSettings().cameraFeaturesEnabled;

  defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    if (permission === 'media' && cameraAllowed()) {
      logger.info('Allowed a camera permission request; monitoring is enabled by the user');
      callback(true);
      return;
    }
    logger.warn(`Denied a permission request for "${permission}"`);
    callback(false);
  });

  defaultSession.setPermissionCheckHandler((_contents, permission) => {
    if (permission === 'media' && cameraAllowed()) {
      return true;
    }
    logger.warn(`Denied a permission check for "${permission}"`);
    return false;
  });

  // Blocks the renderer from being granted access to a specific USB/HID/serial
  // device even if a permission request were somehow approved.
  defaultSession.setDevicePermissionHandler(() => false);
}

/**
 * Serves the built renderer over `app://`. Every request is resolved inside the
 * build output directory and anything that escapes it is refused, so the scheme
 * cannot be used to read arbitrary files.
 */
function registerAppProtocol(): void {
  const rendererRoot = join(import.meta.dirname, '../renderer');

  protocol.handle(APP_SCHEME, async (request) => {
    const { pathname } = new URL(request.url);
    const relative = pathname === '/' || pathname === '' ? '/index.html' : pathname;
    const target = join(rendererRoot, decodeURIComponent(relative));

    if (!target.startsWith(rendererRoot)) {
      logger.warn(`Refused an app:// request outside the renderer root: ${pathname}`);
      return new Response('Not found', { status: 404 });
    }

    try {
      const contents = await readFile(target);
      // Uint8Array rather than the Node Buffer subclass, which Response rejects.
      return new Response(new Uint8Array(contents), {
        headers: { 'content-type': contentTypeFor(target) },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function contentTypeFor(path: string): string {
  if (path.endsWith('.html')) return 'text/html; charset=utf-8';
  if (path.endsWith('.js') || path.endsWith('.mjs')) return 'text/javascript; charset=utf-8';
  if (path.endsWith('.css')) return 'text/css; charset=utf-8';
  if (path.endsWith('.wasm')) return 'application/wasm';
  if (path.endsWith('.json')) return 'application/json';
  if (path.endsWith('.png')) return 'image/png';
  if (path.endsWith('.svg')) return 'image/svg+xml';
  // The face-landmark model has no registered type; it is fetched as bytes.
  return 'application/octet-stream';
}

async function bootstrap(): Promise<void> {
  applyPermissionPolicy();
  registerAppProtocol();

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
