import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dialog, type BrowserWindow } from 'electron';
import type { PilotExportOutcome } from '@shared/contracts/ipc';
import { err, ok, type Result } from '@shared/types/result';
import type { MonitoringService } from '@core/sessions/monitoringService';
import type { Logger } from '@infrastructure/logging/logger';

/**
 * Writing a pilot export to disk.
 *
 * ## Why the main process owns this
 *
 * The renderer asks; it never chooses a path, never sees one, and never writes
 * anything. The folder comes from a native picker the user drives, so the only
 * location this can ever write to is one a person selected in that moment. A
 * renderer-supplied path would be an arbitrary-write primitive dressed up as a
 * feature, and no amount of validation makes that a good trade for a button
 * that already has a perfectly good native dialog.
 *
 * ## Cancellation
 *
 * Closing the picker resolves as `cancelled`, not as an error. Nothing is
 * written and nothing is reported as broken.
 */

export interface PilotExportOptions {
  service: MonitoringService;
  logger: Logger;
  getMainWindow: () => BrowserWindow | null;
}

/**
 * A folder name that is stable, sortable, and legal on Windows.
 *
 * Colons are not permitted in a Windows path, so the ISO instant is reshaped
 * rather than truncated — keeping the time means two exports on the same day do
 * not collide, and losing it would mean the second silently overwriting the
 * first.
 */
export function exportFolderName(exportedAt: Date, participantCode: string): string {
  const stamp = exportedAt
    .toISOString()
    .replaceAll(':', '')
    .replace(/\.\d{3}Z$/, 'Z');
  return `visual-recovery-${participantCode}-${stamp}`;
}

export function createPilotExportController(options: PilotExportOptions) {
  return async function exportPilotData(): Promise<Result<PilotExportOutcome>> {
    // Built before the dialog opens so a refusal — unreadable storage, a failed
    // write of the participant code — is reported without first making the user
    // pick a folder for an export that was never going to happen.
    const prepared = await options.service.preparePilotExport();
    if (!prepared.ok) {
      return err(prepared.error);
    }

    const window = options.getMainWindow();
    if (window === null || window.isDestroyed()) {
      return err('The application window is not available, so a folder cannot be chosen.');
    }

    const picked = await dialog.showOpenDialog(window, {
      title: 'Choose a folder for your Visual Recovery export',
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: 'Export here',
    });

    if (picked.canceled || picked.filePaths.length === 0) {
      return ok({ status: 'cancelled' });
    }

    const parent = picked.filePaths[0];
    if (parent === undefined) {
      return ok({ status: 'cancelled' });
    }

    const directory = join(parent, exportFolderName(new Date(), prepared.value.participantCode));

    try {
      // `recursive` so an existing folder is not an error, but the name carries
      // a timestamp, so in practice this always creates a fresh one and an
      // earlier export is never overwritten.
      await mkdir(directory, { recursive: true });
      for (const file of prepared.value.files) {
        await writeFile(join(directory, file.name), file.contents, 'utf8');
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      options.logger.error('Could not write the pilot export', error);
      return err(
        `The export could not be written: ${detail}. Nothing was sent anywhere; ` +
          'try a folder you can write to, such as Documents.',
      );
    }

    options.logger.info(`Wrote a pilot export of ${String(prepared.value.files.length)} files`);

    return ok({
      status: 'written',
      directory,
      fileNames: prepared.value.files.map((file) => file.name),
      participantCode: prepared.value.participantCode,
    });
  };
}
