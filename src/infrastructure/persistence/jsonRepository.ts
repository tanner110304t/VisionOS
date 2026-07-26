import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import type { PersistedState } from '@shared/types/domain';
import { err, ok, type Result } from '@shared/types/result';
import { CURRENT_SCHEMA_VERSION } from '@shared/validation/persistence.schemas';
import type { LoadedState, LocalRepository } from '@core/domain/repository';
import { defaultUserSettings } from '@core/domain/settings';
import { migrateToCurrent } from '@infrastructure/persistence/migrations';

/** The single current store file. */
const STATE_FILE = 'state.json';

/** The four files written by the original, unversioned layout. */
const LEGACY_FILES = ['settings.json', 'sessions.json', 'interventions.json', 'check-ins.json'];

const TEMP_SUFFIX = '.tmp';
const BACKUP_SUFFIX = '.bak';

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * True for files this application created inside its own data directory.
 *
 * Deletion is driven by this predicate rather than by a recursive wipe, so a
 * directory that happens to contain something else — because a user pointed the
 * app at a shared folder, or another tool wrote there — never loses that file.
 */
function isApplicationOwnedFile(name: string): boolean {
  if (name === STATE_FILE || LEGACY_FILES.includes(name)) {
    return true;
  }
  const isDerived = name.endsWith(TEMP_SUFFIX) || name.endsWith(BACKUP_SUFFIX);
  if (!isDerived) {
    return false;
  }
  // Only temp/backup files derived from our own file names, so an unrelated
  // `notes.txt.bak` sitting in the same folder is left alone.
  return [STATE_FILE, ...LEGACY_FILES].some((owned) => name.startsWith(`${owned}.`));
}

/**
 * A typed JSON repository holding one versioned document.
 *
 * Chosen over SQLite because the data volume is tiny and a native module would
 * add a build-tool dependency and packaging friction on Windows. Every read is
 * schema-validated, so a corrupt or hand-edited file surfaces as an error
 * instead of flowing into the domain.
 *
 * Writes go to a temporary file and are renamed into place. `rename` over an
 * existing file is atomic on both Windows and POSIX, so an interrupted write
 * leaves the previous document intact rather than a half-written one.
 */
export class JsonLocalRepository implements LocalRepository {
  private readonly directory: string;

  constructor(baseDirectory: string) {
    // Resolved once so every later path check compares against a real absolute
    // path and no caller-supplied name can escape it.
    this.directory = resolve(baseDirectory);
  }

  describeLocation(): string {
    return this.directory;
  }

  async load(): Promise<Result<LoadedState>> {
    const raw = await this.readRawDocument();
    if (!raw.ok) {
      return err(raw.error);
    }

    if (raw.value === null) {
      return ok({
        state: {
          settings: { ...defaultUserSettings },
          sessions: [],
          interventions: [],
          checkIns: [],
        },
        migrated: false,
        appliedSteps: [],
      });
    }

    const migrated = migrateToCurrent(raw.value.document, { ...defaultUserSettings });
    if (!migrated.ok) {
      return err(migrated.error);
    }

    if (migrated.value.migrated) {
      // The originals are preserved before anything is rewritten, so a failed
      // or wrong migration is always recoverable by hand.
      const backedUp = await this.backupSources(raw.value.sourceFiles);
      if (!backedUp.ok) {
        return err(backedUp.error);
      }
      const written = await this.save(migrated.value.state);
      if (!written.ok) {
        return err(written.error);
      }
      const cleaned = await this.removeMigratedLegacyFiles(raw.value.sourceFiles);
      if (!cleaned.ok) {
        return err(cleaned.error);
      }
    }

    return ok(migrated.value);
  }

  async save(state: PersistedState): Promise<Result<void>> {
    const document = { schemaVersion: CURRENT_SCHEMA_VERSION, ...state };
    const target = this.resolveOwned(STATE_FILE);
    if (!target.ok) {
      return err(target.error);
    }
    const temporary = `${target.value}.${randomUUID()}${TEMP_SUFFIX}`;

    try {
      await mkdir(this.directory, { recursive: true });
      await writeFile(temporary, JSON.stringify(document, null, 2), 'utf8');
      await rename(temporary, target.value);
      return ok(undefined);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {
        // The temp file is already unreachable and the original document is
        // untouched; the write error below is the one worth reporting.
      });
      return err(`Could not write ${STATE_FILE}: ${describeError(error)}`);
    }
  }

  /**
   * Deletes every application-owned file, then recreates an empty store so the
   * application remains usable. Files this application does not own are left
   * exactly as they are.
   */
  async deleteAllData(): Promise<Result<void>> {
    let entries: string[];
    try {
      entries = await readdir(this.directory);
    } catch (error) {
      if (isMissingFileError(error)) {
        // Nothing has ever been written. Recreating the empty store is still
        // the documented post-condition.
        return this.save({
          settings: { ...defaultUserSettings },
          sessions: [],
          interventions: [],
          checkIns: [],
        });
      }
      return err(`Could not read the data folder: ${describeError(error)}`);
    }

    const failures: string[] = [];
    for (const entry of entries) {
      if (!isApplicationOwnedFile(entry)) {
        continue;
      }
      const target = this.resolveOwned(entry);
      if (!target.ok) {
        failures.push(target.error);
        continue;
      }
      try {
        await rm(target.value, { force: true });
      } catch (error) {
        // `force` already absorbs "not there"; anything reaching here is a real
        // I/O failure and must not be reported as a successful deletion.
        failures.push(`${entry}: ${describeError(error)}`);
      }
    }

    if (failures.length > 0) {
      return err(`Some local data could not be deleted: ${failures.join('; ')}`);
    }

    return this.save({
      settings: { ...defaultUserSettings },
      sessions: [],
      interventions: [],
      checkIns: [],
    });
  }

  /* ------------------------------------------------------------- internals */

  /**
   * Joins a file name onto the data directory and refuses anything that would
   * land outside it, so a name containing separators or `..` cannot reach a
   * sibling folder.
   */
  private resolveOwned(fileName: string): Result<string> {
    if (fileName !== basename(fileName)) {
      return err(`Refusing to use an unsafe file name: ${fileName}`);
    }
    const candidate = resolve(this.directory, fileName);
    if (dirname(candidate) !== this.directory) {
      return err(`Refusing to touch a path outside the data folder: ${fileName}`);
    }
    return ok(candidate);
  }

  private async readRawDocument(): Promise<
    Result<{ document: unknown; sourceFiles: string[] } | null>
  > {
    const current = await this.readJsonFile(STATE_FILE);
    if (!current.ok) {
      return err(current.error);
    }
    if (current.value !== null) {
      return ok({ document: current.value, sourceFiles: [STATE_FILE] });
    }

    // No current document: fall back to the original four-file layout and
    // present it as a version 1 document for the migration chain.
    const legacy = await this.readLegacyDocument();
    if (!legacy.ok) {
      return err(legacy.error);
    }
    return ok(legacy.value);
  }

  private async readLegacyDocument(): Promise<
    Result<{ document: unknown; sourceFiles: string[] } | null>
  > {
    const sourceFiles: string[] = [];
    const contents: Record<string, unknown> = {};

    for (const fileName of LEGACY_FILES) {
      const parsed = await this.readJsonFile(fileName);
      if (!parsed.ok) {
        return err(parsed.error);
      }
      if (parsed.value !== null) {
        sourceFiles.push(fileName);
        contents[fileName] = parsed.value;
      }
    }

    if (sourceFiles.length === 0) {
      return ok(null);
    }

    return ok({
      document: {
        schemaVersion: 1,
        settings: contents['settings.json'] ?? null,
        sessions: contents['sessions.json'] ?? [],
        interventions: contents['interventions.json'] ?? [],
        checkIns: contents['check-ins.json'] ?? [],
      },
      sourceFiles,
    });
  }

  private async readJsonFile(fileName: string): Promise<Result<unknown>> {
    const target = this.resolveOwned(fileName);
    if (!target.ok) {
      return err(target.error);
    }
    try {
      const contents = await readFile(target.value, 'utf8');
      return ok(JSON.parse(contents));
    } catch (error) {
      if (isMissingFileError(error)) {
        return ok(null);
      }
      if (error instanceof SyntaxError) {
        return err(`${fileName} is not valid JSON: ${error.message}`);
      }
      return err(`Could not read ${fileName}: ${describeError(error)}`);
    }
  }

  private async backupSources(sourceFiles: string[]): Promise<Result<void>> {
    for (const fileName of sourceFiles) {
      const source = this.resolveOwned(fileName);
      if (!source.ok) {
        return err(source.error);
      }
      const destination = this.resolveOwned(`${fileName}.migration${BACKUP_SUFFIX}`);
      if (!destination.ok) {
        return err(destination.error);
      }
      try {
        const contents = await readFile(source.value, 'utf8');
        await writeFile(destination.value, contents, 'utf8');
      } catch (error) {
        return err(`Could not back up ${fileName} before migrating: ${describeError(error)}`);
      }
    }
    return ok(undefined);
  }

  /** Removes the legacy originals once their contents live in the new document. */
  private async removeMigratedLegacyFiles(sourceFiles: string[]): Promise<Result<void>> {
    for (const fileName of sourceFiles) {
      if (!LEGACY_FILES.includes(fileName)) {
        continue;
      }
      const target = this.resolveOwned(fileName);
      if (!target.ok) {
        return err(target.error);
      }
      try {
        await rm(target.value, { force: true });
      } catch (error) {
        return err(`Could not remove the migrated file ${fileName}: ${describeError(error)}`);
      }
    }
    return ok(undefined);
  }
}
