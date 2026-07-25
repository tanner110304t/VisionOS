import { Notification } from 'electron';
import type { NotificationAdapter, NotificationRequest, SensorStatus } from '@core/sensors';
import type { Logger } from '@infrastructure/logging/logger';

/**
 * System notifications, used only in `assist` intervention mode. In `passive`
 * mode nothing is ever pushed to the desktop — suggestions appear in the window
 * and wait there.
 */
export class ElectronNotificationAdapter implements NotificationAdapter {
  readonly status: SensorStatus;

  constructor(private readonly logger: Logger) {
    const supported = Notification.isSupported();
    this.status = supported
      ? { availability: 'available', detail: 'System notifications are available.' }
      : {
          availability: 'failed',
          detail: 'This system does not support notifications; suggestions stay in the window.',
        };
  }

  notify(request: NotificationRequest): void {
    if (this.status.availability !== 'available') {
      return;
    }
    try {
      new Notification({ title: request.title, body: request.body, silent: true }).show();
    } catch (error) {
      this.logger.error('Could not show a notification', error);
    }
  }
}
