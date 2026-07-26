import { BrowserWindow } from 'electron';
import type { Logger } from '@infrastructure/logging/logger';

export interface MainWindowOptions {
  preloadPath: string;
  /** Dev-server URL, or null in a production build. */
  rendererUrl: string | null;
  /** Path to the built index.html, used when `rendererUrl` is null. */
  rendererFile: string;
  iconPath: string | null;
  logger: Logger;
  /** True once the user has genuinely quit, so close should not hide to tray. */
  isQuitting: () => boolean;
  /**
   * Called the first time the window is closed to the tray, so the user is told
   * once that the application is still running.
   */
  onHiddenToTray: () => void;
}

/**
 * Creates the single application window with Electron's secure defaults made
 * explicit rather than assumed. See SECURITY.md for the rationale behind each
 * flag; changing any of them is a security decision, not a preference.
 */
export function createMainWindow(options: MainWindowOptions): BrowserWindow {
  const window = new BrowserWindow({
    width: 1_040,
    height: 760,
    minWidth: 880,
    minHeight: 620,
    show: false,
    backgroundColor: '#0f1720',
    title: 'Vision Workload',
    ...(options.iconPath === null ? {} : { icon: options.iconPath }),
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      // No <webview> is used anywhere; leaving it enabled would be an
      // unnecessary way to load foreign content.
      webviewTag: false,
      spellcheck: false,
    },
  });

  window.once('ready-to-show', () => {
    window.show();
  });

  // The renderer only ever displays local application UI. Any attempt to
  // navigate elsewhere is a bug or an attack, so it is blocked and logged.
  const allowedOrigin = options.rendererUrl === null ? null : new URL(options.rendererUrl).origin;
  window.webContents.on('will-navigate', (event, url) => {
    const isAllowed =
      (allowedOrigin !== null && url.startsWith(allowedOrigin)) || url.startsWith('file://');
    if (!isAllowed) {
      event.preventDefault();
      options.logger.warn('Blocked an attempt to navigate away from the application UI');
    }
  });

  // No feature opens a second window or an external page.
  window.webContents.setWindowOpenHandler(() => {
    options.logger.warn('Blocked an attempt to open a new window');
    return { action: 'deny' };
  });

  window.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
    options.logger.warn('Blocked an attempt to attach a webview');
  });

  window.on('close', (event) => {
    // Closing the window hides it to the tray so a running session is not
    // ended by accident. A session therefore keeps running while the window is
    // hidden, which the user is told about the first time it happens.
    // Quit — from the tray or the menu — really quits.
    if (!options.isQuitting()) {
      event.preventDefault();
      window.hide();
      options.onHiddenToTray();
    }
  });

  if (options.rendererUrl !== null) {
    void window.loadURL(options.rendererUrl);
  } else {
    void window.loadFile(options.rendererFile);
  }

  return window;
}

/** Brings the window back from the tray. */
export function revealWindow(window: BrowserWindow): void {
  if (window.isMinimized()) {
    window.restore();
  }
  window.show();
  window.focus();
}
