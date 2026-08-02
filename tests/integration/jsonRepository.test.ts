import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PersistedState } from '@shared/types/domain';
import { CURRENT_SCHEMA_VERSION } from '@shared/validation/persistence.schemas';
import { defaultUserSettings } from '@core/domain/settings';
import { JsonLocalRepository } from '@infrastructure/persistence/jsonRepository';
import { makeCheckIn, makeIntervention, makeSession, makeSettings } from '../support/fixtures';
import { expectErr, expectOk } from '../support/harness';

let directory: string;
let repository: JsonLocalRepository;

function stateWith(overrides: Partial<PersistedState> = {}): PersistedState {
  return {
    settings: makeSettings(),
    sessions: [],
    interventions: [],
    checkIns: [],
    ...overrides,
  };
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'vision-workload-test-'));
  repository = new JsonLocalRepository(directory);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('reading before anything is written', () => {
  it('returns default settings and empty collections', async () => {
    const loaded = await repository.load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    expect(loaded.value.state.settings).toEqual(defaultUserSettings);
    expect(loaded.value.state.sessions).toEqual([]);
    expect(loaded.value.migrated).toBe(false);
  });
});

describe('round-tripping the document', () => {
  it('writes one versioned file and reads it back', async () => {
    const state = stateWith({
      settings: makeSettings({ interventionMode: 'assist' }),
      sessions: [makeSession()],
      checkIns: [makeCheckIn()],
    });
    expectOk(await repository.save(state));

    const files = await readdir(directory);
    expect(files).toEqual(['state.json']);

    const written: unknown = JSON.parse(await readFile(join(directory, 'state.json'), 'utf8'));
    expect(written).toMatchObject({ schemaVersion: CURRENT_SCHEMA_VERSION });

    const loaded = await repository.load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.state.settings.interventionMode).toBe('assist');
    expect(loaded.value.state.sessions).toHaveLength(1);
  });

  it('replaces the document rather than accumulating records', async () => {
    expectOk(await repository.save(stateWith({ sessions: [makeSession({ id: 'a' })] })));
    expectOk(await repository.save(stateWith({ sessions: [makeSession({ id: 'b' })] })));

    const loaded = await repository.load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.state.sessions.map((item) => item.id)).toEqual(['b']);
  });

  it('leaves no temporary files behind', async () => {
    expectOk(await repository.save(stateWith()));
    const files = await readdir(directory);
    expect(files.filter((name) => name.endsWith('.tmp'))).toHaveLength(0);
  });
});

describe('refusing unreadable data', () => {
  it('reports malformed JSON instead of silently starting empty', async () => {
    await writeFile(join(directory, 'state.json'), '{ not json', 'utf8');
    expect(expectErr(await repository.load())).toContain('not valid JSON');
  });

  it('reports a hand-edited document instead of loading it', async () => {
    await writeFile(
      join(directory, 'state.json'),
      JSON.stringify({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        settings: {},
        sessions: [],
        interventions: [],
        checkIns: [],
      }),
      'utf8',
    );
    expect(expectErr(await repository.load())).toContain('not valid');
  });

  it('leaves the unreadable file exactly as it was', async () => {
    const original = '{ not json';
    await writeFile(join(directory, 'state.json'), original, 'utf8');
    await repository.load();
    expect(await readFile(join(directory, 'state.json'), 'utf8')).toBe(original);
  });

  it('refuses a document written by a newer build', async () => {
    await writeFile(join(directory, 'state.json'), JSON.stringify({ schemaVersion: 99 }), 'utf8');
    expect(expectErr(await repository.load())).toContain('Update the application');
  });
});

describe('migrating the original four-file layout', () => {
  async function writeLegacyStore(): Promise<void> {
    await writeFile(
      join(directory, 'settings.json'),
      JSON.stringify({
        monitoringEnabled: true,
        cameraFeaturesEnabled: false,
        launchAtStartup: false,
        notificationsEnabled: false,
        interventionMode: 'assist',
        interventionIntensity: 'standard',
        preferredWorkingDistance: 'typical',
        dataRetentionPreference: 'keep-until-deleted',
        onboardingCompletedAt: '2026-01-01T09:00:00.000Z',
      }),
      'utf8',
    );
    await writeFile(
      join(directory, 'sessions.json'),
      JSON.stringify([
        {
          id: 'legacy-session',
          startedAt: '2026-01-01T09:00:00.000Z',
          endedAt: '2026-01-01T10:00:00.000Z',
          status: 'ended',
          activeDurationSeconds: 600,
          idleDurationSeconds: 60,
          meaningfulBreakCount: 1,
          cameraEnabled: false,
          mode: 'activity-only',
        },
      ]),
      'utf8',
    );
    await writeFile(
      join(directory, 'interventions.json'),
      JSON.stringify([makeIntervention()]),
      'utf8',
    );
    await writeFile(join(directory, 'check-ins.json'), JSON.stringify([makeCheckIn()]), 'utf8');
  }

  it('upgrades on load without losing data', async () => {
    await writeLegacyStore();
    const loaded = await repository.load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    expect(loaded.value.migrated).toBe(true);
    expect(loaded.value.state.sessions[0]?.id).toBe('legacy-session');
    expect(loaded.value.state.settings.interventionMode).toBe('assist');
    expect(loaded.value.state.interventions).toHaveLength(1);
    expect(loaded.value.state.checkIns).toHaveLength(1);
  });

  it('keeps a recoverable backup of every original file', async () => {
    await writeLegacyStore();
    expectOk(await repository.load());

    const files = await readdir(directory);
    expect(files).toContain('settings.json.migration.bak');
    expect(files).toContain('sessions.json.migration.bak');
    expect(files).toContain('interventions.json.migration.bak');
    expect(files).toContain('check-ins.json.migration.bak');
  });

  it('removes the originals once the new document is written', async () => {
    await writeLegacyStore();
    expectOk(await repository.load());

    const files = await readdir(directory);
    expect(files).toContain('state.json');
    expect(files).not.toContain('settings.json');
    expect(files).not.toContain('sessions.json');
  });

  it('is idempotent across repeated loads', async () => {
    await writeLegacyStore();
    const first = await repository.load();
    const second = await repository.load();
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    expect(second.value.migrated).toBe(false);
    expect(second.value.state.sessions).toEqual(first.value.state.sessions);
  });

  it('refuses a corrupt legacy file rather than discarding it', async () => {
    await writeLegacyStore();
    await writeFile(join(directory, 'sessions.json'), '[{"id":"broken"}]', 'utf8');

    expect(expectErr(await repository.load())).toContain('version 1');
    // The original is still on disk, untouched.
    const files = await readdir(directory);
    expect(files).toContain('sessions.json');
    expect(files).not.toContain('state.json');
  });
});

describe('deleting all local data', () => {
  it('removes application files and recreates an empty store', async () => {
    expectOk(
      await repository.save(stateWith({ sessions: [makeSession()], checkIns: [makeCheckIn()] })),
    );

    expectOk(await repository.deleteAllData());

    const loaded = await repository.load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.state.sessions).toEqual([]);
    expect(loaded.value.state.checkIns).toEqual([]);
    expect(loaded.value.state.settings).toEqual(defaultUserSettings);
  });

  it('removes orphaned temporary files left by an interrupted write', async () => {
    expectOk(await repository.save(stateWith()));
    await writeFile(join(directory, 'state.json.abandoned.tmp'), 'partial', 'utf8');
    await writeFile(join(directory, 'sessions.json.old.tmp'), 'partial', 'utf8');

    expectOk(await repository.deleteAllData());

    const files = await readdir(directory);
    expect(files.filter((name) => name.endsWith('.tmp'))).toHaveLength(0);
  });

  it('removes migration backups', async () => {
    expectOk(await repository.save(stateWith()));
    await writeFile(join(directory, 'settings.json.migration.bak'), '{}', 'utf8');

    expectOk(await repository.deleteAllData());

    expect(await readdir(directory)).not.toContain('settings.json.migration.bak');
  });

  it('leaves unrelated sibling files and folders untouched', async () => {
    expectOk(await repository.save(stateWith({ sessions: [makeSession()] })));
    await writeFile(join(directory, 'notes.txt'), 'personal', 'utf8');
    await writeFile(join(directory, 'notes.txt.bak'), 'personal backup', 'utf8');
    await mkdir(join(directory, 'unrelated-folder'));
    await writeFile(join(directory, 'unrelated-folder', 'keep.json'), '{}', 'utf8');

    expectOk(await repository.deleteAllData());

    const files = await readdir(directory);
    expect(files).toContain('notes.txt');
    expect(files).toContain('notes.txt.bak');
    expect(files).toContain('unrelated-folder');
    expect(await readFile(join(directory, 'notes.txt'), 'utf8')).toBe('personal');
    expect(await readFile(join(directory, 'unrelated-folder', 'keep.json'), 'utf8')).toBe('{}');
  });

  it('succeeds when the folder does not exist yet', async () => {
    const missing = join(directory, 'not-created-yet');
    const fresh = new JsonLocalRepository(missing);
    expectOk(await fresh.deleteAllData());
    expect(await readdir(missing)).toEqual(['state.json']);
  });
});
