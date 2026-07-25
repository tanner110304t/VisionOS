import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MonitoringSession, SymptomCheckIn } from '@shared/types/domain';
import { defaultUserSettings } from '@core/domain/settings';
import { JsonLocalRepository } from '@infrastructure/persistence/jsonRepository';

let directory: string;
let repository: JsonLocalRepository;

const session: MonitoringSession = {
  id: 'session-1',
  startedAt: '2026-01-01T09:00:00.000Z',
  endedAt: null,
  status: 'active',
  activeDurationSeconds: 120,
  idleDurationSeconds: 30,
  meaningfulBreakCount: 1,
  cameraEnabled: false,
  mode: 'activity-only',
};

const checkIn: SymptomCheckIn = {
  id: 'check-in-1',
  recordedAt: '2026-01-01T09:30:00.000Z',
  sessionId: 'session-1',
  overallDiscomfort: 5,
  dryness: 4,
  temporaryBlur: 1,
  focusingDifficulty: 2,
  headache: 0,
  optionalNotes: null,
};

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'vision-workload-test-'));
  repository = new JsonLocalRepository(directory);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('reading before anything is written', () => {
  it('returns default settings rather than failing', async () => {
    const result = await repository.loadSettings();
    expect(result.ok && result.value).toEqual(defaultUserSettings);
  });

  it('returns empty collections', async () => {
    const sessions = await repository.listSessions();
    const checkIns = await repository.listCheckIns();
    expect(sessions.ok && sessions.value).toEqual([]);
    expect(checkIns.ok && checkIns.value).toEqual([]);
  });
});

describe('round-tripping records', () => {
  it('persists and reloads settings', async () => {
    const settings = { ...defaultUserSettings, interventionMode: 'assist' as const };
    expect((await repository.saveSettings(settings)).ok).toBe(true);
    const loaded = await repository.loadSettings();
    expect(loaded.ok && loaded.value.interventionMode).toBe('assist');
  });

  it('updates a session in place rather than duplicating it', async () => {
    expect((await repository.upsertSession(session)).ok).toBe(true);
    expect(
      (await repository.upsertSession({ ...session, status: 'ended', activeDurationSeconds: 300 }))
        .ok,
    ).toBe(true);

    const sessions = await repository.listSessions();
    expect(sessions.ok && sessions.value).toHaveLength(1);
    expect(sessions.ok && sessions.value[0]?.activeDurationSeconds).toBe(300);
  });

  it('appends check-ins', async () => {
    expect((await repository.addCheckIn(checkIn)).ok).toBe(true);
    expect((await repository.addCheckIn({ ...checkIn, id: 'check-in-2' })).ok).toBe(true);
    const stored = await repository.listCheckIns();
    expect(stored.ok && stored.value).toHaveLength(2);
  });

  it('leaves no temporary files behind', async () => {
    await repository.upsertSession(session);
    const files = await readdir(directory);
    expect(files.filter((name) => name.endsWith('.tmp'))).toHaveLength(0);
  });
});

describe('rejecting invalid data', () => {
  it('refuses to write a record that fails validation', async () => {
    const result = await repository.upsertSession({
      ...session,
      activeDurationSeconds: -5,
    });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error).toContain('Refusing to save');
  });

  it('refuses a check-in with an out-of-range value', async () => {
    const result = await repository.addCheckIn({ ...checkIn, dryness: 42 });
    expect(result.ok).toBe(false);
  });

  it('reports a hand-edited file as an error instead of loading it', async () => {
    await writeFile(join(directory, 'sessions.json'), '[{"id":"broken"}]', 'utf8');
    const result = await repository.listSessions();
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error).toContain('not valid');
  });

  it('reports malformed JSON as an error instead of crashing', async () => {
    await writeFile(join(directory, 'settings.json'), '{ not json', 'utf8');
    const result = await repository.loadSettings();
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error).toContain('not valid JSON');
  });
});

describe('deleting all data', () => {
  it('removes every stored file and leaves the repository usable', async () => {
    await repository.saveSettings({ ...defaultUserSettings, notificationsEnabled: false });
    await repository.upsertSession(session);
    await repository.addCheckIn(checkIn);

    expect((await repository.deleteAllData()).ok).toBe(true);

    const remaining = await readdir(directory);
    expect(remaining).toHaveLength(0);

    const settings = await repository.loadSettings();
    expect(settings.ok && settings.value).toEqual(defaultUserSettings);
  });

  it('succeeds when there is nothing to delete', async () => {
    expect((await repository.deleteAllData()).ok).toBe(true);
  });
});
