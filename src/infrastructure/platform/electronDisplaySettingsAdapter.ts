import { screen } from 'electron';
import type { DisplayInfo, DisplaySettingsAdapter, SensorStatus } from '@core/sensors';
import type { Logger } from '@infrastructure/logging/logger';

/**
 * Reads display geometry through Electron. Used later to reason about text size
 * and legibility suggestions; nothing consumes it in this version beyond
 * proving the adapter boundary works.
 */
export class ElectronDisplaySettingsAdapter implements DisplaySettingsAdapter {
  readonly status: SensorStatus = {
    availability: 'available',
    detail: 'Reads display resolution and scale factor from the operating system.',
  };

  constructor(private readonly logger: Logger) {}

  listDisplays(): DisplayInfo[] {
    try {
      const primaryId = screen.getPrimaryDisplay().id;
      return screen.getAllDisplays().map((display) => ({
        id: String(display.id),
        widthPixels: display.size.width,
        heightPixels: display.size.height,
        scaleFactor: display.scaleFactor,
        isPrimary: display.id === primaryId,
      }));
    } catch (error) {
      this.logger.error('Could not read display configuration', error);
      return [];
    }
  }
}
