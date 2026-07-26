import { Notification } from 'electron';
import type {
  NotificationAdapter,
  NotificationDelivery,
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

  constructor(options: NotificationAdapterOptions) {
    this.logger = options.logger;
    this.onActivated = options.onActivated;

    const supported = Notification.isSupported();
    this.status = supported
      ? { availability: 'available', detail: 'System notifications are available.' }
      : {
          availability: 'failed',
          detail: 'This system does not support notifications; suggestions stay in the window.',
        };
  }

  notify(request: NotificationRequest): NotificationDelivery {
    if (this.status.availability !== 'available') {
      return 'unsupported';
    }
    try {
      const notification = new Notification({
        title: request.title,
        body: request.body,
        silent: true,
      });

      notification.on('click', () => {
        this.onActivated(request.interventionId ?? null);
      });

      notification.show();
      return 'delivered';
    } catch (error) {
      // A failed notification must never stop monitoring; the suggestion still
      // exists in the window. The failure is recorded rather than hidden.
      this.logger.error('Could not show a notification', error);
      return 'failed';
    }
  }
}
