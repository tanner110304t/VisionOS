import { describe, expect, it } from 'vitest';
import { pruneByRetention } from '@core/privacy/retention';

const now = new Date('2026-03-01T12:00:00.000Z');

const records = [
  { id: 'recent', at: '2026-02-28T12:00:00.000Z' },
  { id: 'old', at: '2026-01-01T12:00:00.000Z' },
  { id: 'broken', at: 'not-a-date' },
];

describe('retention preferences', () => {
  it('keeps everything when set to keep-until-deleted', () => {
    const kept = pruneByRetention(records, 'keep-until-deleted', now, (r) => r.at);
    expect(kept).toHaveLength(3);
  });

  it('keeps nothing when set to session-only', () => {
    expect(pruneByRetention(records, 'session-only', now, (r) => r.at)).toHaveLength(0);
  });

  it('drops records older than thirty days', () => {
    const kept = pruneByRetention(records, 'thirty-days', now, (r) => r.at);
    expect(kept.map((r) => r.id)).not.toContain('old');
    expect(kept.map((r) => r.id)).toContain('recent');
  });

  it('never destroys a record whose timestamp cannot be parsed', () => {
    const kept = pruneByRetention(records, 'thirty-days', now, (r) => r.at);
    expect(kept.map((r) => r.id)).toContain('broken');
  });

  it('does not mutate the input array', () => {
    pruneByRetention(records, 'thirty-days', now, (r) => r.at);
    expect(records).toHaveLength(3);
  });
});
