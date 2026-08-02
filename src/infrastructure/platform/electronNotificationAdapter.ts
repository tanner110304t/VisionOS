import { app, Notification } from 'electron';
import type {
  NotificationAdapter,
  NotificationDelivery,
  NotificationOutcome,
  NotificationRequest,
  SensorStatus,
} from '@core/sensors';
import type { Logger } from '@infrastructure/logging/logger';

export interface NotificationAdapterOptions {
  logger: Logger;
  /**
   * Called when the user clicks a notification. The main process uses this to
   * restore the window and open the suggestion it referred to.
   */
  onActivated: (interventionId: string | null) => void;
}

/**
 * The identity Windows files a toast under.
 *
 * Windows does not deliver a toast to an application it cannot name. The
 * identity must match a Start Menu shortcut carrying the same value, which an
 * installer normally creates — so this is a single constant used in both
 * development and production rather than something derived from the running
 * executable, because a value that changes between runs can never match a
 * shortcut.
 */
export const WINDOWS_APP_ID = 'com.visionworkload.desktop';

/**
 * Whether the identity has been applied to this process yet.
 *
 * Module-level because the thing being guarded is process-global: Electron's
 * Windows toast presenter is created lazily on first contact with
 * `Notification` — including a bare `Notification.isSupported()` — and it
 * captures whatever AppUserModelID the process holds *at that moment*, for the
 * rest of the process's life.
 */
let identityApplied = false;

/**
 * Names this process to Windows, and must run before anything touches
 * `Notification`.
 *
 * This ordering is the whole feature. The application used to call this from
 * `bootstrap()` — after `app.whenReady()` — while the adapter was constructed at
 * module scope, and the adapter's constructor calls `Notification.isSupported()`.
 * That single call initialised the presenter first, so every toast for the rest
 * of the run was filed under Electron's default `electron.app.Electron` instead
 * of the configured identity.
 *
 * Nothing reported this. Windows accepted each toast, logged it as delivered,
 * and then displayed nothing, because `electron.app.Electron` has no Start Menu
 * entry to attribute it to. `show` fired, `failed` did not, and the Windows
 * event log named the wrong identity — which is the only place the truth
 * appeared.
 */
export function applyWindowsApplicationIdentity(): void {
  if (process.platform !== 'win32') {
    identityApplied = true;
    return;
  }
  app.setAppUserModelId(WINDOWS_APP_ID);
  identityApplied = true;
}

/** Test seam: forget that the identity was applied. */
export function resetWindowsApplicationIdentityForTests(): void {
  identityApplied = false;
}

/**
 * How long to wait for Windows to accept or reject a toast.
 *
 * Long enough for the shell to answer on a busy machine, short enough that a
 * suggestion is never noticeably held up. Silence past this point is reported
 * as silence, not as success.
 */
const DELIVERY_CONFIRMATION_MS = 2_000;

/**
 * Native desktop notifications, created in the main process so they arrive even
 * when the window is hidden to the tray.
 *
 * Used only in `assist` intervention mode. In `passive` mode nothing is ever
 * pushed to the desktop — suggestions appear in the window and wait there.
 */
export class ElectronNotificationAdapter implements NotificationAdapter {
  readonly status: SensorStatus;
  private readonly logger: Logger;
  private readonly onActivated: (interventionId: string | null) => void;
  /** True when this build cannot guarantee Windows knows who it is. */
  private readonly needsWindowsSetup: boolean;

  /**
   * Every notification still capable of being clicked.
   *
   * Without this the object is unreachable the moment `notify` resolves: the
   * only edge left is notification → listener, never the reverse, so the whole
   * cycle is collectable. A collected notification cannot deliver its click,
   * which is the half of the feature that matters most — a toast nobody can act
   * on is decoration. Entries are removed when the notification is clicked or
   * closed, so this cannot grow without bound.
   */
  private readonly live = new Set<Notification>();

  constructor(options: NotificationAdapterOptions) {
    this.logger = options.logger;
    this.onActivated = options.onActivated;

    // An unpackaged Windows build has no installer and therefore no Start Menu
    // shortcut carrying the application identity. Electron can set the identity,
    // but nothing on the system resolves it, so Windows discards the toast. This
    // is a property of how the application is being run, not a fault, and the
    // user is told exactly what to do about it rather than left with silence.
    this.needsWindowsSetup = process.platform === 'win32' && !app.isPackaged;

    // Loud, because the failure it catches is completely silent otherwise: every
    // toast would be filed under Electron's default identity, Windows would
    // accept and discard each one, and nothing in the application would know.
    if (process.platform === 'win32' && !identityApplied) {
      this.logger.error(
        'The notification adapter was constructed before the Windows application identity ' +
          'was applied. Electron initialises its toast presenter on first contact with ' +
          'Notification and keeps whatever identity the process held at that moment, so ' +
          'toasts will be filed under electron.app.Electron and silently discarded. Call ' +
          'applyWindowsApplicationIdentity() first.',
      );
    }

    // Note this call itself initialises the presenter on Windows, which is why
    // the check above has to come first.
    const supported = Notification.isSupported();
    this.status = supported
      ? { availability: 'available', detail: 'System notifications are available.' }
      : {
          availability: 'failed',
          detail: 'This system does not support notifications; suggestions stay in the window.',
        };
  }

  /**
   * Shows a notification and reports what actually happened to it.
   *
   * The returned outcome describes delivery, not the call. `show()` not
   * throwing has never been evidence of anything: Windows reports a rejected
   * toast asynchronously through `failed`, and discards an unattributable one
   * without reporting at all. Both of those used to be reported as success, so
   * the application told users "Sent" about a toast that did not exist.
   *
   * Three outcomes are therefore distinguished and none of them is guessed:
   * the shell said it showed it, the shell said it refused it, or the shell
   * said nothing at all — which is not the same as either.
   */
  notify(request: NotificationRequest): Promise<NotificationOutcome> {
    if (this.status.availability !== 'available') {
      return Promise.resolve({
        delivery: 'unsupported',
        state: 'unsupported',
        reason: 'This system does not support desktop notifications.',
      });
    }

    let notification: Notification;
    try {
      notification = new Notification({
        title: request.title,
        body: request.body,
        silent: true,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error('Could not create a notification', error);
      return Promise.resolve({ delivery: 'failed', state: 'failed', reason });
    }

    return new Promise<NotificationOutcome>((resolve) => {
      let settled = false;

      const onShow = (): void => {
        settle({ delivery: 'delivered', state: 'delivered', reason: null });
      };
      const onFailed = (_event: Electron.Event, error: string): void => {
        this.logger.error(`Windows rejected a notification: ${error}`);
        settle({ delivery: 'failed', state: 'failed', reason: error });
      };
      const onClick = (): void => {
        this.live.delete(notification);
        this.onActivated(request.interventionId ?? null);
      };
      const onClose = (): void => {
        this.live.delete(notification);
      };

      this.live.add(notification);
      notification.on('close', onClose);

      const settle = (outcome: NotificationOutcome): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        // The click listener outlives this promise deliberately — the user
        // clicks long after delivery is settled. The other two cannot fire
        // again meaningfully and are removed so nothing accumulates.
        notification.removeListener('show', onShow);
        notification.removeListener('failed', onFailed);
        resolve(outcome);
      };

      const timer = setTimeout(() => {
        settle(this.describeSilence());
      }, DELIVERY_CONFIRMATION_MS);
      // Node keeps the process alive for a pending timer; this one must not
      // hold up a quit.
      timer.unref();

      notification.on('show', onShow);
      notification.on('failed', onFailed);
      notification.on('click', onClick);

      try {
        notification.show();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.error('Could not show a notification', error);
        // Nothing was shown, so nothing can be clicked.
        this.live.delete(notification);
        settle({ delivery: 'failed', state: 'failed', reason });
      }
    });
  }

  /**
   * What it means when Windows says nothing at all.
   *
   * The answer is always `timed-out`, because that is the only thing actually
   * observed. An earlier version reported `setup-required` on any unpackaged
   * Windows build, which asserted a cause rather than recording an outcome —
   * Focus assist produces byte-identical silence, and so does a notification
   * the user has disabled for this app. Naming one of them as *the* reason
   * would have sent someone to fix the wrong thing.
   *
   * The likely causes go in `reason`, ordered by how likely they are for this
   * build, and offered as candidates rather than as a diagnosis.
   */
  private describeSilence(): NotificationOutcome {
    const shared =
      'Windows neither showed nor refused the notification within two seconds, so what ' +
      'happened to it is unknown. Suggestions still appear in the window.';

    if (this.needsWindowsSetup) {
      return {
        delivery: 'failed',
        state: 'timed-out',
        reason:
          `${shared} The likeliest cause for a development build is that it has no Start ` +
          'Menu entry, leaving Windows no application to attribute the toast to: run ' +
          '"npm run setup:notifications" once, then restart the app. Otherwise check that ' +
          'notifications are allowed for this app in Settings › System › Notifications, and ' +
          'that Focus assist is off.',
      };
    }
    return {
      delivery: 'failed',
      state: 'timed-out',
      reason:
        `${shared} Check that notifications are allowed for this app in Settings › System › ` +
        'Notifications, and that Focus assist is off.',
    };
  }
}

/** Convenience for callers that only care about the persisted three states. */
export function deliveryOf(outcome: NotificationOutcome): NotificationDelivery {
  return outcome.delivery;
}
