import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { app, BrowserWindow, powerMonitor, protocol, session, type WebContents } from 'electron';
import { contentTypeFor, isInsideAfterLinks, resolveAppRequest } from './security/appProtocolPath';
import {
  decideMediaPermission,
  describeDecision,
  normaliseMediaTypes,
  type MediaPermissionContext,
} from './security/mediaPermissionPolicy';
import { IpcChannel, type AppSnapshot, type NavigationTarget } from '@shared/contracts/ipc';
import type { Result } from '@shared/types/result';
import { resolveThresholds } from '@shared/config/thresholds';
import { systemClock } from '@core/domain/clock';
import { randomIdFactory } from '@core/domain/identifiers';
import { AdaptiveInterventionPolicy } from '@core/interventions/adaptiveInterventionPolicy';
import { MonitoringService } from '@core/sessions/monitoringService';
import { SystemIdleActivityMonitor } from '@infrastructure/activity/systemIdleActivityMonitor';
import { createLogger } from '@infrastructure/logging/logger';
import { JsonLocalRepository } from '@infrastructure/persistence/jsonRepository';
import {
  applyWindowsApplicationIdentity,
  ElectronNotificationAdapter,
} from '@infrastructure/platform/electronNotificationAdapter';
import { registerIpcHandlers } from './ipc/registerIpcHandlers';
import { createPilotExportController } from './pilotExportController';
import { createTrayController, type TrayController } from './tray';
import { decideLaunch, mayBootstrap } from './instanceGuard';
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

/**
 * True while the screen is locked or the machine is asleep.
 *
 * Capture must stop in both cases. Nobody is at the screen, so there is nothing
 * to observe; a camera left open across a lock would keep the hardware
 * indicator lit on an unattended machine, which is precisely the behaviour this
 * application promises not to have.
 *
 * The session itself keeps running. Lock and sleep are interruptions to
 * *observation*, not to the work period, and ending the session would discard a
 * user's afternoon because they stepped away for coffee.
 */
let captureSuspended = false;

/** Both halves of the lifecycle question, in one place. */
function lifecycleAllowsCapture(): boolean {
  return !isQuitting && !captureSuspended;
}

/**
 * Windows marks a window that is fully covered by another as *occluded* and
 * backgrounds its renderer, which is a separate mechanism from the page
 * visibility that `backgroundThrottling` controls. Without this, working in a
 * maximised browser over the top of Visual Recovery would stop the sampling
 * loop even though the window was never minimised or hidden.
 *
 * Must be set before the app is ready, which is why it sits here rather than in
 * `bootstrap`.
 */
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

/**
 * Name this process to Windows **before anything touches `Notification`**.
 *
 * Electron creates its Windows toast presenter lazily, on first contact with
 * the Notification API, and it captures the process's AppUserModelID at that
 * moment for the rest of the run. The adapter constructed below calls
 * `Notification.isSupported()` in its constructor, so this has to happen first —
 * see `electronNotificationAdapter.ts` for what happened when it did not.
 *
 * Deliberately at module scope rather than inside `bootstrap`. Waiting for
 * `whenReady` is exactly what put this after the adapter, and the underlying
 * Win32 call has no readiness requirement of its own.
 */
applyWindowsApplicationIdentity();

/**
 * A second launch focuses the existing window instead of monitoring twice.
 *
 * The decision is held rather than acted on inline because `app.quit()` is
 * asynchronous: it returns, module evaluation continues, and `whenReady` still
 * fires. Without the guard on `bootstrap` at the bottom of this file, a second
 * instance would part-boot — tray, window, IPC, camera — inside a process that
 * is already quitting. See `instanceGuard.ts`.
 */
const launch = decideLaunch(app.requestSingleInstanceLock());
if (launch === 'defer-to-existing-instance') {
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
  // The adaptive engine drives real delivery. The legacy near-work policy
  // remains in the tree and is still tested, but nothing constructs it: leaving
  // two live decision paths is how the advertised one ends up dead code.
  policy: new AdaptiveInterventionPolicy(),
  notifications,
  thresholds,
  environment: {
    appVersion: app.getVersion(),
    platform: process.platform,
    isDevelopment,
    mockSensorsEnabled: process.env.VW_MOCK_SENSORS === '1',
    cameraFeaturesAvailable,
  },
  captureAllowedByLifecycle: lifecycleAllowsCapture,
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

  // Fire and forget: this is a courtesy notice, and whether Windows showed it
  // does not change what the application does next.
  void notifications.notify({
    title: 'Visual Recovery is still running',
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

  /** The live facts the policy needs. Read fresh on every request. */
  const context = (): MediaPermissionContext => ({
    assetsAvailable: cameraFeaturesAvailable,
    userEnabledCamera: service.getSettings().cameraFeaturesEnabled,
    // A preference is not consent to observe right now. Outside an active
    // session — absent, paused, ended, interrupted — nothing is permitted.
    sessionActive: service.isMonitoringActive(),
    lifecycleAllowsCapture: lifecycleAllowsCapture(),
  });

  const senderIsOurWindow = (contents: WebContents | null): boolean =>
    contents !== null && mainWindow !== null && !mainWindow.isDestroyed()
      ? contents.id === mainWindow.webContents.id
      : false;

  const originIsOurs = (origin: string | undefined): boolean => {
    if (origin === undefined || origin === '') {
      return false;
    }
    // Development is served by Vite over localhost; production over app://.
    const devServerUrl = process.env.ELECTRON_RENDERER_URL;
    if (devServerUrl !== undefined && origin.startsWith(new URL(devServerUrl).origin)) {
      return true;
    }
    return origin.startsWith(`${APP_SCHEME}://`);
  };

  defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const decision = decideMediaPermission(
      {
        permission,
        mediaTypes: normaliseMediaTypes('mediaTypes' in details ? details.mediaTypes : undefined),
        fromTrustedSender: senderIsOurWindow(contents),
        fromTrustedOrigin: originIsOurs(details.requestingUrl),
      },
      context(),
    );

    // Logged as a category only: no URL, frame content, or user data.
    if (decision.allowed) {
      logger.info(describeDecision(permission, decision));
    } else {
      logger.warn(describeDecision(permission, decision));
    }
    callback(decision.allowed);
  });

  defaultSession.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    const decision = decideMediaPermission(
      {
        permission,
        // A check carries no media-type list; treat it as the video-only
        // question the renderer will actually ask.
        mediaTypes: ['video'],
        fromTrustedSender: senderIsOurWindow(contents),
        fromTrustedOrigin: originIsOurs(requestingOrigin),
      },
      context(),
    );

    if (!decision.allowed) {
      logger.warn(describeDecision(permission, decision));
    }
    void details;
    return decision.allowed;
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
    const resolved = resolveAppRequest({
      requestUrl: request.url,
      method: request.method,
      rendererRoot,
    });

    if (!resolved.ok) {
      // The reason is logged, but the response is a bare 404: telling a caller
      // *why* a path was refused, or echoing the path back, is free
      // reconnaissance. No absolute filesystem path is ever returned.
      logger.warn(`Refused an app:// request (${resolved.reason})`);
      return new Response('Not found', { status: 404 });
    }

    try {
      // In a packaged build the asset directory is written by the installer and
      // contains no links, so this should never fire — but "should never" is not
      // a control, and the check costs one stat.
      if (!(await isInsideAfterLinks(rendererRoot, resolved.filePath, realpath))) {
        logger.warn('Refused an app:// request (symlink-escapes-root)');
        return new Response('Not found', { status: 404 });
      }

      const contents = await readFile(resolved.filePath);
      // Uint8Array rather than the Node Buffer subclass, which Response rejects.
      return new Response(new Uint8Array(contents), {
        headers: { 'content-type': contentTypeFor(resolved.filePath) },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

async function bootstrap(): Promise<void> {
  applyPermissionPolicy();
  registerAppProtocol();
  watchPowerLifecycle();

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

  registerIpcHandlers({
    service,
    logger,
    getMainWindow: () => mainWindow,
    exportPilotData: createPilotExportController({
      service,
      logger,
      getMainWindow: () => mainWindow,
    }),
  });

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

/**
 * Stops and restarts capture around lock and sleep.
 *
 * Nothing here ends the session or touches stored data; it only flips the flag
 * the permission policy and the renderer both read. Registered after the app is
 * ready because `powerMonitor` is not usable before that.
 *
 * `resume` and `unlock-screen` do not themselves reopen the camera. They clear
 * the flag and publish a snapshot; the renderer's pipeline restarts if — and
 * only if — every other condition still holds. Monitoring that was switched off
 * during the lock stays off.
 */
function watchPowerLifecycle(): void {
  const setSuspended = (suspended: boolean, event: string): void => {
    if (captureSuspended === suspended) {
      return;
    }
    captureSuspended = suspended;
    logger.info(`Camera capture ${suspended ? 'suspended' : 'resumed'} (${event})`);
    publishSnapshot(service.buildSnapshot());
  };

  powerMonitor.on('suspend', () => {
    setSuspended(true, 'suspend');
  });
  powerMonitor.on('lock-screen', () => {
    setSuspended(true, 'lock-screen');
  });
  powerMonitor.on('resume', () => {
    setSuspended(false, 'resume');
  });
  powerMonitor.on('unlock-screen', () => {
    setSuspended(false, 'unlock-screen');
  });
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

// The guard, not a formality. A process that lost the single-instance lock must
// not build a window, claim the tray, register IPC handlers, or open a camera on
// its way out — see  for what that looked like from a user
// trying to restart the application.
if (mayBootstrap(launch)) {
  app
    .whenReady()
    .then(bootstrap)
    .catch((error: unknown) => {
      logger.error('The application failed to start', error);
      app.quit();
    });
}
