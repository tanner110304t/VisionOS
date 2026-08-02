import { describe, expect, it } from 'vitest';
import { csvDocument, csvField } from '@core/pilot/csv';
import {
  EXPORT_SCHEMA_VERSION,
  buildPilotExport,
  participantCodeFrom,
} from '@core/pilot/pilotExport';
import { exportFolderName } from '@main/pilotExportController';
import { makeCheckIn, makeIntervention, makeSession, makeSettings } from '../support/fixtures';

/**
 * The export is the only thing in this product capable of putting a user's
 * records somewhere else, so these tests are written adversarially: what a
 * hostile value in a field can do to the file, and what must never appear in
 * one however the records got that way.
 */

const EXPORTED_AT = new Date('2026-06-15T14:30:00.000Z');

function build(state: Partial<Parameters<typeof buildPilotExport>[0]['state']> = {}) {
  return buildPilotExport({
    state: {
      settings: makeSettings(),
      sessions: [],
      interventions: [],
      checkIns: [],
      ...state,
    },
    participantCode: 'VR-ABCD-2345',
    appVersion: '0.1.0-test',
    exportedAt: EXPORTED_AT,
  });
}

function fileNamed(name: string, files = build()): string {
  const found = files.find((file) => file.name === name);
  if (found === undefined) {
    throw new Error(`The export did not contain ${name}`);
  }
  return found.contents;
}

describe('CSV field encoding', () => {
  it('quotes a value containing a comma, a quote, or a newline', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('line\nbreak')).toBe('"line\nbreak"');
  });

  it('neutralises every leader a spreadsheet would treat as a formula', () => {
    // The attack this exists for: a cell that runs a command when the file is
    // opened on a machine that trusts it.
    for (const payload of [
      '=1+1',
      '+1',
      '-1',
      '@SUM(A1)',
      "=cmd|' /c calc'!A0",
      '\tlead',
      '\rlead',
    ]) {
      const encoded = csvField(payload);
      const unquoted = encoded.startsWith('"') ? encoded.slice(1, -1) : encoded;
      expect(unquoted.startsWith("'")).toBe(true);
    }
  });

  it('leaves an ordinary value alone', () => {
    expect(csvField('completed')).toBe('completed');
    expect(csvField(42)).toBe('42');
    expect(csvField(true)).toBe('true');
  });

  it('writes an empty field for null and undefined, never a zero', () => {
    expect(csvField(null)).toBe('');
    expect(csvField(undefined)).toBe('');
    expect(csvField(0)).toBe('0');
  });

  it('writes an empty field for a value that has no CSV representation', () => {
    expect(csvField(Number.NaN)).toBe('');
    expect(csvField(Number.POSITIVE_INFINITY)).toBe('');
  });

  it('emits CRLF rows and a trailing newline', () => {
    expect(csvDocument(['a', 'b'], [[1, 2]])).toBe('a,b\r\n1,2\r\n');
  });
});

describe('what the export contains', () => {
  it('writes exactly the five documented files', () => {
    expect(
      build()
        .map((file) => file.name)
        .sort(),
    ).toEqual(['README.md', 'check-ins.csv', 'interventions.csv', 'manifest.json', 'sessions.csv']);
  });

  it('records the export schema version in the manifest', () => {
    const manifest: unknown = JSON.parse(fileNamed('manifest.json'));
    expect((manifest as { exportSchemaVersion: number }).exportSchemaVersion).toBe(
      EXPORT_SCHEMA_VERSION,
    );
  });

  it('carries three unambiguous time columns on every timestamped row', () => {
    const files = build({
      sessions: [makeSession({ id: 's1', startedAt: '2026-06-10T08:15:00.000Z' })],
    });
    const header = fileNamed('sessions.csv', files).split('\r\n')[0] ?? '';
    expect(header).toContain('started_at_utc');
    expect(header).toContain('started_local_date');
    expect(header).toContain('local_utc_offset_minutes');
  });
});

describe('what the export must never contain', () => {
  it('excludes the free-text note, recording only that one exists', () => {
    const secret = 'my name is a real person and I have a diagnosis';
    const files = build({
      checkIns: [makeCheckIn({ id: 'c1', optionalNotes: secret })],
    });

    for (const file of files) {
      expect(file.contents).not.toContain(secret);
    }

    const rows = fileNamed('check-ins.csv', files).split('\r\n');
    expect(rows[0]).toContain('has_note');
    expect(rows[1]).toContain('true');
  });

  it('reports has_note as false for a note that is only whitespace', () => {
    const files = build({ checkIns: [makeCheckIn({ id: 'c1', optionalNotes: '   ' })] });
    expect(fileNamed('check-ins.csv', files).split('\r\n')[1]).toContain('false');
  });

  it('says in machine-readable form that it holds no free text or imagery', () => {
    const manifest = JSON.parse(fileNamed('manifest.json')) as {
      contains: Record<string, boolean>;
    };
    expect(manifest.contains).toEqual({
      freeText: false,
      cameraImagery: false,
      identityFields: false,
      networkTelemetry: false,
    });
  });

  it('never writes an unanswered outcome as an answer', () => {
    const files = build({
      interventions: [
        makeIntervention({
          id: 'i1',
          response: 'completed',
          perceivedRelief: null,
          wasDisruptive: null,
          postInterventionRating: null,
        }),
      ],
    });
    const row = fileNamed('interventions.csv', files).split('\r\n')[1] ?? '';
    // Three trailing empty fields: relief, disruption, rating. Not "same",
    // not "false", not "0".
    expect(row.endsWith(',,,')).toBe(true);
  });
});

describe('the participant code', () => {
  it('is prefixed, grouped, and drawn from an unambiguous alphabet', () => {
    const code = participantCodeFrom('9f4c2855-9f79-4b39-a8d0-e1d42de1d5f3');
    expect(code).toMatch(/^VR-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
  });

  it('is stable for the same identifier and different for a different one', () => {
    const id = '11111111-2222-3333-4444-555555555555';
    expect(participantCodeFrom(id)).toBe(participantCodeFrom(id));
    expect(participantCodeFrom(id)).not.toBe(
      participantCodeFrom('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'),
    );
  });

  it('produces a well-formed code even from an identifier with no usable characters', () => {
    expect(participantCodeFrom('----')).toMatch(/^VR-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
  });
});

describe('the export folder name', () => {
  it('contains no character that is illegal in a Windows path', () => {
    const name = exportFolderName(EXPORTED_AT, 'VR-ABCD-2345');
    expect(name).not.toMatch(/[<>:"/\\|?*]/);
    expect(name).toContain('VR-ABCD-2345');
  });

  it('keeps the time, so two exports on one day cannot overwrite each other', () => {
    const morning = exportFolderName(new Date('2026-06-15T09:00:00.000Z'), 'VR-ABCD-2345');
    const evening = exportFolderName(new Date('2026-06-15T21:00:00.000Z'), 'VR-ABCD-2345');
    expect(morning).not.toBe(evening);
  });
});
