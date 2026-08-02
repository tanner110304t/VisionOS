import { beforeEach, describe, expect, it } from 'vitest';
import { createHarness, expectErr, expectOk, type Harness } from '../support/harness';
import { makeSettings } from '../support/fixtures';

/**
 * Preparing a pilot export, at the service boundary.
 *
 * The file writing and the folder picker live in the main process and are not
 * exercised here; what is exercised is everything that decides *what* gets
 * written, which is the part that can leak something or lie about it.
 */

let harness: Harness;

beforeEach(() => {
  harness = createHarness({ policy: 'adaptive' });
});

async function prepare() {
  const result = await harness.service.preparePilotExport();
  expectOk(result);
  if (!result.ok) {
    throw new Error('unreachable');
  }
  return result.value;
}

describe('the participant code', () => {
  it('is absent until the first export', () => {
    expect(harness.service.getSettings().pilotParticipantCode).toBeNull();
  });

  it('is minted on the first export and persisted immediately', async () => {
    const first = await prepare();
    expect(first.participantCode).toMatch(/^VR-/);
    expect(harness.service.getSettings().pilotParticipantCode).toBe(first.participantCode);
    // Persisted, not merely held in memory: a code that only existed in memory
    // would change on restart and split one participant into two.
    expect(harness.repository.peek().settings.pilotParticipantCode).toBe(first.participantCode);
  });

  it('is the same on every later export', async () => {
    const first = await prepare();
    const second = await prepare();
    expect(second.participantCode).toBe(first.participantCode);
  });

  it('appears in every row of every CSV', async () => {
    await harness.service.start();
    await harness.work(5);
    const { files, participantCode } = await prepare();

    const sessions = files.find((file) => file.name === 'sessions.csv')?.contents ?? '';
    const rows = sessions.trim().split('\r\n').slice(1);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.startsWith(participantCode)).toBe(true);
    }
  });

  it('is forgotten when the user deletes everything', async () => {
    const first = await prepare();
    expect(first.participantCode).toMatch(/^VR-/);

    expectOk(await harness.service.deleteAllData());
    expect(harness.service.getSettings().pilotParticipantCode).toBeNull();

    // A fresh code, so records exported after a deletion cannot be tied back to
    // records exported before it.
    const afterDeletion = await prepare();
    expect(afterDeletion.participantCode).not.toBe(first.participantCode);
  });

  it('cannot be set by a settings update from the renderer', async () => {
    // The field is omitted from the update schema, so a payload carrying it is
    // ignored rather than obeyed. A renderer that could choose the code could
    // choose an identifying one, or one shared with another installation.
    expectOk(
      await harness.service.updateSettings({
        pilotParticipantCode: 'VR-EVIL-0000',
        monitoringEnabled: true,
      }),
    );
    expect(harness.service.getSettings().pilotParticipantCode).toBeNull();
  });
});

describe('what an export refuses to do', () => {
  it('refuses while stored data could not be read', async () => {
    const blocked = createHarness({ policy: 'adaptive' });
    // The very first load fails, the way a corrupt file would.
    blocked.repository.load = () =>
      Promise.resolve({ ok: false, error: 'state.json is not valid JSON' });
    await blocked.service.initialize();
    expect(blocked.service.isStorageBlocked()).toBe(true);

    const message = expectErr(await blocked.service.preparePilotExport());
    expect(message).toMatch(/could not be read/i);
    // No code was minted for an export that cannot honestly happen.
    expect(blocked.service.getSettings().pilotParticipantCode).toBeNull();
  });

  it('reports the write failure rather than minting a code it cannot persist', async () => {
    harness.repository.failNextSaves(1, 'disk is full');
    const message = expectErr(await harness.service.preparePilotExport());
    expect(message).toMatch(/disk is full/i);
    expect(harness.service.getSettings().pilotParticipantCode).toBeNull();
  });
});

describe('the export reflects what is actually stored', () => {
  it('carries the sessions, suggestions and check-ins that exist', async () => {
    expectOk(await harness.service.start());
    await harness.work(3);
    expectOk(
      await harness.service.submitCheckIn({
        overallDiscomfort: 4,
        dryness: 3,
        temporaryBlur: 0,
        focusingDifficulty: 1,
        headache: 0,
        optionalNotes: 'private thoughts',
        kind: 'baseline',
      }),
    );

    const { files } = await prepare();
    const checkIns = files.find((file) => file.name === 'check-ins.csv')?.contents ?? '';

    expect(checkIns).toContain('baseline');
    // The note is not in the file; only the fact that there is one.
    expect(checkIns).not.toContain('private thoughts');
    expect(checkIns.trim().split('\r\n')[1]).toContain('true');
  });

  it('produces header-only files when nothing has been recorded', async () => {
    const { files } = await prepare();
    for (const name of ['sessions.csv', 'interventions.csv', 'check-ins.csv']) {
      const contents = files.find((file) => file.name === name)?.contents ?? '';
      expect(contents.trim().split('\r\n')).toHaveLength(1);
    }
  });

  it('reports the settings that were in force, since they explain the timing', async () => {
    expectOk(await harness.service.updateSettings({ maximumInterventionsPerHour: 4 }));
    const { files } = await prepare();
    const manifest = JSON.parse(
      files.find((file) => file.name === 'manifest.json')?.contents ?? '{}',
    ) as { settingsContext: { maximumInterventionsPerHour: number } };

    expect(manifest.settingsContext.maximumInterventionsPerHour).toBe(4);
  });
});

describe('an export of an existing installation', () => {
  it('keeps a participant code that was already stored', async () => {
    const existing = createHarness({
      policy: 'adaptive',
      initialState: {
        settings: makeSettings({ pilotParticipantCode: 'VR-KEEP-2345' }),
        sessions: [],
        interventions: [],
        checkIns: [],
      },
    });
    expectOk(await existing.service.initialize());

    const result = await existing.service.preparePilotExport();
    expectOk(result);
    expect(result.ok && result.value.participantCode).toBe('VR-KEEP-2345');
  });
});
