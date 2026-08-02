import { Menu, Tray, nativeImage } from 'electron';
import type { AppSnapshot } from '@shared/contracts/ipc';
import type { Logger } from '@infrastructure/logging/logger';

export interface TrayCallbacks {
  onOpen: () => void;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onEndSession: () => void;
  onOpenCheckIn: () => void;
  onQuit: () => void;
}

export interface TrayOptions {
  iconPath: string | null;
  logger: Logger;
  callbacks: TrayCallbacks;
}

export interface TrayController {
  update(snapshot: AppSnapshot): void;
  destroy(): void;
}

function describeStatus(snapshot: AppSnapshot): string {
  if (snapshot.session === null) {
    return 'Not monitoring';
  }
  switch (snapshot.session.status) {
    case 'active':
      return 'Monitoring · active';
    case 'paused':
      return 'Monitoring · paused';
    case 'ended':
    case 'interrupted':
      return 'Not monitoring';
  }
}

/**
 * The tray is the always-available control surface: it states what the app is
 * doing right now and lets the user stop it without opening the window.
 * Returns null if the platform refuses to create a tray, which is not fatal.
 */
export function createTrayController(options: TrayOptions): TrayController | null {
  const image =
    options.iconPath === null
      ? nativeImage.createEmpty()
      : nativeImage.createFromPath(options.iconPath);

  let tray: Tray;
  try {
    tray = new Tray(image);
  } catch (error) {
    options.logger.error('Could not create the tray icon; continuing without a tray', error);
    return null;
  }

  const render = (snapshot: AppSnapshot): void => {
    const status = describeStatus(snapshot);
    const isActive = snapshot.session?.status === 'active';
    const isPaused = snapshot.session?.status === 'paused';
    const hasSession = isActive || isPaused;

    const menu = Menu.buildFromTemplate([
      { label: `Visual Recovery — ${status}`, enabled: false },
      { type: 'separator' },
      { label: 'Open application', click: options.callbacks.onOpen },
      { type: 'separator' },
      {
        label: 'Start monitoring',
        enabled: !hasSession && snapshot.settings.monitoringEnabled,
        click: options.callbacks.onStart,
      },
      { label: 'Pause monitoring', enabled: isActive, click: options.callbacks.onPause },
      { label: 'Resume monitoring', enabled: isPaused, click: options.callbacks.onResume },
      { label: 'End session', enabled: hasSession, click: options.callbacks.onEndSession },
      { type: 'separator' },
      { label: 'Record a check-in…', click: options.callbacks.onOpenCheckIn },
      { type: 'separator' },
      { label: 'Quit', click: options.callbacks.onQuit },
    ]);

    tray.setToolTip(`Visual Recovery — ${status}`);
    tray.setContextMenu(menu);
  };

  tray.on('click', options.callbacks.onOpen);

  return {
    update: render,
    destroy: () => {
      tray.destroy();
    },
  };
}
