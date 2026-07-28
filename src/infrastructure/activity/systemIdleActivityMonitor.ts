import { powerMonitor } from 'electron';
import type { ActivityMonitor, SensorStatus } from '@core/sensors';
import type { Logger } from '@infrastructure/logging/logger';

/**
 * The always-on sensor. It asks the operating system how many seconds have
 * passed since the last keyboard or pointer input, and is the only input used
 * when the optional camera pipeline is off.
 *
 * This reads a duration and nothing else — no key codes, no window titles, no
 * process names. There is no keyboard hook anywhere in this application.
 */
export class SystemIdleActivityMonitor implements ActivityMonitor {
  readonly status: SensorStatus = {
    availability: 'available',
    detail: 'Reads operating-system idle time only. No input content is observed.',
  };

  private failureReported = false;

  constructor(private readonly logger: Logger) {}

  getSystemIdleSeconds(): number {
    try {
      return powerMonitor.getSystemIdleTime();
    } catch (error) {
      // Treat an unreadable idle time as "user is active": over-counting active
      // time is the conservative failure, since it can only suggest more breaks.
      if (!this.failureReported) {
        this.failureReported = true;
        this.logger.error('Could not read system idle time; assuming the user is active', error);
      }
      return 0;
    }
  }
}
