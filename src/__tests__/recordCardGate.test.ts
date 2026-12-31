import { describe, expect, it } from 'vitest';
import { personalRecordCardAllowed } from '@/lib/prs/record-card-gate';

// PR #259 exposure review: the club's "new personal record" card must respect every
// opt-out the app already has. An opted-out runner never gets a club card.

type Row = Record<string, unknown>;
interface Opts {
  athlete?: Row | null;
  /** Columns the database doesn't have yet (migration not pasted). */
  missing?: string[];
  athleteError?: boolean;
  feed?: Array<{ activity_id: string; payload: Row | null }>;
  feedError?: boolean;
  throws?: boolean;
}

function fakeDb(o: Opts) {
  const selects: string[] = [];
  const db = {
    from(table: string) {
      if (o.throws) throw new Error('boom');
      const f: { cols?: string; in?: string[] } = {};
      const b: Record<string, unknown> = {
        select: (c: string) => { f.cols = c; if (table === 'athletes') selects.push(c); return b; },
        eq: () => b,
        in: (_c: string, v: string[]) => { f.in = v; return b; },
        maybeSingle: async () => {
          if (o.athleteError) return { data: null, error: { code: '500', message: 'down' } };
          const miss = (o.missing ?? []).find((m) => f.cols!.split(', ').includes(m));
          if (miss) return { data: null, error: { code: '42703', message: `column athletes.${miss} does not exist` } };
          return { data: o.athlete === undefined ? { id: 'me' } : o.athlete, error: null };
        },
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(o.feedError
          ? { data: null, error: { message: 'x' } }
          : { data: (o.feed ?? []).filter((r) => (f.in ?? []).includes(r.activity_id)), error: null }).then(resolve),
      };
      return b;
    },
  };
  return { db: db as never, selects };
}

const ok = (o: Opts) => personalRecordCardAllowed(fakeDb(o).db, 'me', ['g-today', 's-today']);

describe('personalRecordCardAllowed', () => {
  it('a runner with no opt-out gets the card', async () => {
    expect(await ok({ athlete: { id: 'me', approved: true, is_test_account: false, leaderboard_opt_out: false, default_hidden_fields: ['heart_rate'] } })).toBe(true);
  });

  it('leaderboard / records opt-out (195): no card', async () => {
    expect(await ok({ athlete: { id: 'me', leaderboard_opt_out: true } })).toBe(false);
  });

  it('hides pace by default (193 default_hidden_fields): no card', async () => {
    expect(await ok({ athlete: { id: 'me', default_hidden_fields: ['pace'] } })).toBe(false);
  });

  it('a stored pace on this run is ignored (pace can no longer be hidden, 31.12.2026): the card stays', async () => {
    expect(await ok({ feed: [{ activity_id: 's-today', payload: { hiddenFields: ['pace'] } }] })).toBe(true);
    expect(await ok({ feed: [{ activity_id: 'g-today', payload: { hiddenFields: ['calories'] } }] })).toBe(true);
    // Another run's hidden pace doesn't matter.
    expect(await ok({ feed: [{ activity_id: 'other', payload: { hiddenFields: ['pace'] } }] })).toBe(true);
  });

  it('test account (201): no card', async () => {
    expect(await ok({ athlete: { id: 'me', is_test_account: true } })).toBe(false);
  });

  it('pending runner: no card', async () => {
    expect(await ok({ athlete: { id: 'me', approved: false } })).toBe(false);
  });

  it('fails closed: athlete read error, no row, feed read error, a throw', async () => {
    expect(await ok({ athleteError: true })).toBe(false);
    expect(await ok({ athlete: null })).toBe(false);
    expect(await ok({ feedError: true })).toBe(false);
    expect(await ok({ throws: true })).toBe(false);
  });

  it('a column not pasted yet is a setting nobody turned on — dropped, the rest still checked', async () => {
    const { db, selects } = fakeDb({ missing: ['leaderboard_opt_out', 'is_test_account'], athlete: { id: 'me' } });
    expect(await personalRecordCardAllowed(db, 'me', ['g-today'])).toBe(true);
    expect(selects.at(-1)).not.toMatch(/leaderboard_opt_out|is_test_account/);
    expect(selects.at(-1)).toMatch(/default_hidden_fields/);
    // ...and with the remaining column still saying "hide pace", still no card.
    const hid = fakeDb({ missing: ['leaderboard_opt_out'], athlete: { id: 'me', default_hidden_fields: ['pace'] } });
    expect(await personalRecordCardAllowed(hid.db, 'me', ['g-today'])).toBe(false);
  });
});
