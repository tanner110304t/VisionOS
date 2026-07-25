import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type {
  Intervention,
  MonitoringSession,
  SymptomCheckIn,
  UserSettings,
} from '@shared/types/domain';
import { err, ok, type Result } from '@shared/types/result';
import {
  interventionSchema,
  monitoringSessionSchema,
  symptomCheckInSchema,
  userSettingsSchema,
} from '@shared/validation/domain.schemas';
import { parseWith } from '@shared/validation/parse';
import type { LocalRepository } from '@core/domain/repository';
import { defaultUserSettings } from '@core/domain/settings';

const FILES = {
  settings: 'settings.json',
  sessions: 'sessions.json',
  interventions: 'interventions.json',
  checkIns: 'check-ins.json',
} as const;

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
 * A typed JSON repository. Chosen over SQLite for the first shell because the
 * data volume is tiny and a native module would add a build-tool dependency and
 * packaging friction on Windows. Every read is schema-validated, so a corrupt or
 * hand-edited file surfaces as an error instead of flowing into the domain.
 *
 * Writes go to a temporary file and are renamed into place, so an interrupted
 * write cannot leave a half-written record behind.
 */
export class JsonLocalRepository implements LocalRepository {
  constructor(private readonly baseDirectory: string) {}

  describeLocation(): string {
    return this.baseDirectory;
  }

  async loadSettings(): Promise<Result<UserSettings>> {
    const raw = await this.readJson(FILES.settings);
    if (!raw.ok) {
      return err(raw.error);
    }
    if (raw.value === null) {
      return ok({ ...defaultUserSettings });
    }
    const parsed = parseWith(userSettingsSchema, raw.value);
    if (!parsed.ok) {
      return err(`Stored settings are not valid: ${parsed.error}`);
    }
    return ok(parsed.value);
  }

  async saveSettings(settings: UserSettings): Promise<Result<void>> {
    const parsed = parseWith(userSettingsSchema, settings);
    if (!parsed.ok) {
      return err(`Refusing to save invalid settings: ${parsed.error}`);
    }
    return this.writeJson(FILES.settings, parsed.value);
  }

  listSessions(): Promise<Result<MonitoringSession[]>> {
    return this.readCollection(FILES.sessions, monitoringSessionSchema);
  }

  upsertSession(session: MonitoringSession): Promise<Result<void>> {
    return this.upsertById(FILES.sessions, monitoringSessionSchema, session);
  }

  listInterventions(): Promise<Result<Intervention[]>> {
    return this.readCollection(FILES.interventions, interventionSchema);
  }

  upsertIntervention(intervention: Intervention): Promise<Result<void>> {
    return this.upsertById(FILES.interventions, interventionSchema, intervention);
  }

  listCheckIns(): Promise<Result<SymptomCheckIn[]>> {
    return this.readCollection(FILES.checkIns, symptomCheckInSchema);
  }

  async addCheckIn(checkIn: SymptomCheckIn): Promise<Result<void>> {
    const parsed = parseWith(symptomCheckInSchema, checkIn);
    if (!parsed.ok) {
      return err(`Refusing to save an invalid check-in: ${parsed.error}`);
    }
    const existing = await this.listCheckIns();
    if (!existing.ok) {
      return err(existing.error);
    }
    return this.writeJson(FILES.checkIns, [...existing.value, parsed.value]);
  }

  async deleteAllData(): Promise<Result<void>> {
    try {
      for (const fileName of Object.values(FILES)) {
        await rm(join(this.baseDirectory, fileName), { force: true });
      }
      return ok(undefined);
    } catch (error) {
      return err(`Could not delete local data: ${describeError(error)}`);
    }
  }

  /* ------------------------------------------------------------- internals */

  private async readCollection<S extends z.ZodType>(
    fileName: string,
    schema: S,
  ): Promise<Result<z.infer<S>[]>> {
    const raw = await this.readJson(fileName);
    if (!raw.ok) {
      return err(raw.error);
    }
    if (raw.value === null) {
      return ok([]);
    }
    const parsed = parseWith(z.array(schema), raw.value);
    if (!parsed.ok) {
      return err(`Stored records in ${fileName} are not valid: ${parsed.error}`);
    }
    return ok(parsed.value as z.infer<S>[]);
  }

  private async upsertById<S extends z.ZodType<{ id: string }>>(
    fileName: string,
    schema: S,
    record: z.infer<S>,
  ): Promise<Result<void>> {
    const parsed = parseWith(schema, record);
    if (!parsed.ok) {
      return err(`Refusing to save an invalid record to ${fileName}: ${parsed.error}`);
    }
    const existing = await this.readCollection(fileName, schema);
    if (!existing.ok) {
      return err(existing.error);
    }
    const next = existing.value.filter((item) => item.id !== parsed.value.id);
    next.push(parsed.value);
    return this.writeJson(fileName, next);
  }

  private async readJson(fileName: string): Promise<Result<unknown>> {
    try {
      const contents = await readFile(join(this.baseDirectory, fileName), 'utf8');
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

  private async writeJson(fileName: string, value: unknown): Promise<Result<void>> {
    const target = join(this.baseDirectory, fileName);
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await mkdir(this.baseDirectory, { recursive: true });
      await writeFile(temporary, JSON.stringify(value, null, 2), 'utf8');
      await rename(temporary, target);
      return ok(undefined);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {
        // The temp file is already unreachable; the original write error is the
        // one worth reporting, so cleanup failure is intentionally not escalated.
      });
      return err(`Could not write ${fileName}: ${describeError(error)}`);
    }
  }
}
