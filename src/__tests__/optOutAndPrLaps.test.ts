import { describe, it, expect } from 'vitest';
import { leaderboardOptOutIds } from '@/lib/records/opt-out';
import { applyPrLaps } from '@/lib/prs/attach-laps';

/** Minimal thenable query builder standing in for supabase-js. */
function db(result: { data: unknown; error: unknown }, calls: string[] = []) {
  const q: any = {
    select: () => q,
    eq: (c: string, v: unknown) => (calls.push(`eq:${c}=${v}`), q),
    in: (c: string, v: unknown[]) => (calls.push(`in:${c}=${v.join(',')}`), q),
    then: (res: (r: unknown) => unknown) => Promise.resolve(result).then(res),
  };
  return { from: () => q } as any;
}

describe('leaderboardOptOutIds', () => {
  it('returns only rows that are strictly opted out, as strings', async () => {
    const ids = await leaderboardOptOutIds(
      db({ data: [{ id: 'a', leaderboard_opt_out: true }, { id: 'b', leaderboard_opt_out: false }], error: null }),
    );
    expect([...ids]).toEqual(['a']);
  });

  it('short-circuits on an empty id list without querying', async () => {
    const calls: string[] = [];
    const ids = await leaderboardOptOutIds(db({ data: [], error: null }, calls), []);
    expect(ids.size).toBe(0);
    expect(calls).toEqual([]);
  });

  it('narrows to the given ids', async () => {
    const calls: string[] = [];
    await leaderboardOptOutIds(db({ data: [], error: null }, calls), ['x', 'y']);
    expect(calls).toContain('in:id=x,y');
  });

  it('treats a missing column (migration unapplied) as nobody opted out', async () => {
    const ids = await leaderboardOptOutIds(
      db({ data: null, error: { code: '42703', message: 'column leaderboard_opt_out does not exist' } }),
    );
    expect(ids.size).toBe(0);
  });

  it('throws any other read error rather than showing opted-out people', async () => {
    await expect(
      leaderboardOptOutIds(db({ data: null, error: { code: '500', message: 'boom' } })),
    ).rejects.toBeTruthy();
  });
});

describe('applyPrLaps', () => {
  const lap = [{ distance: 1000, duration: 300 }] as any;
  const run = (id: string, distance: number) => ({ id, start_time: '2026-01-01T06:00:00Z', distance, duration: 1800 });

  it('returns the same runs when no laps were loaded', () => {
    const runs = [run('r1', 10000)];
    expect(applyPrLaps(runs, null)).toBe(runs);
  });

  it('returns the same runs when none is long enough to hold a segment', () => {
    const runs = [run('r1', 1000)];
    expect(applyPrLaps(runs, new Map([['r1', lap]]))).toBe(runs);
  });

  it('attaches laps only to the runs that have them', () => {
    const runs = [run('r1', 10000), run('r2', 10000)];
    const out = applyPrLaps(runs, new Map([['r1', lap]]));
    expect((out[0] as any).laps).toBe(lap);
    expect(out[1]).toBe(runs[1]);
  });
});
