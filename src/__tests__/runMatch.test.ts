import { describe, it, expect, vi } from 'vitest';
import { readRunMatch, readRunMatches, saveResolvedLane } from '@/lib/plan-execution/run-match';

const MISSING = (col: string) => ({ code: '42703', message: `column activity_plan_matches.${col} does not exist` });

const NO_TABLE = { code: '42P01', message: 'relation "activity_plan_matches" does not exist' };

/** A tiny chainable stub: every call to from() consumes the next scripted response. */
function db(responses: Array<{ data?: unknown; error?: unknown }>) {
  const selects: string[] = [];
  const update = vi.fn();
  let i = 0;
  const chain = (res: { data?: unknown; error?: unknown }) => {
    const c: Record<string, unknown> = {};
    c.select = (cols: string) => { selects.push(cols); return c; };
    c.eq = () => c;
    c.in = () => Promise.resolve({ data: res.data ?? null, error: res.error ?? null });
    c.maybeSingle = () => Promise.resolve({ data: res.data ?? null, error: res.error ?? null });
    c.update = (patch: unknown) => { update(patch); return c; };
    c.then = (f: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(f);
    return c;
  };
  return { client: { from: () => chain(responses[Math.min(i++, responses.length - 1)]) } as never, selects, update };
}

describe('readRunMatch', () => {
  it('maps a full row and rejects out-of-range lanes', async () => {
    const { client } = db([{ data: { workout_key: 'k', group_number: 2, ran_lane: 3, resolved_lane: 9, lane_source: 'pace' } }]);
    expect(await readRunMatch(client, 'a1')).toEqual({
      workoutKey: 'k', groupNumber: 2, ranLane: 3, resolvedLane: null, laneSource: 'pace',
    });
  });

  it('falls back through older shapes while migrations are unpasted', async () => {
    const { client, selects } = db([
      { error: MISSING('resolved_lane') },
      { error: MISSING('ran_lane') },
      { data: { workout_key: 'k', group_number: null } },
    ]);
    const m = await readRunMatch(client, 'a1');
    expect(selects).toEqual([
      'workout_key, group_number, ran_lane, resolved_lane, lane_source',
      'workout_key, group_number, ran_lane',
      'workout_key, group_number',
    ]);
    expect(m).toEqual({ workoutKey: 'k', groupNumber: null, ranLane: null, resolvedLane: null, laneSource: null });
  });

  it('returns null for no row or no table, and throws when the read failed', async () => {
    expect(await readRunMatch(db([{ data: null }]).client, 'a1')).toBeNull();
    expect(await readRunMatch(db([{ error: NO_TABLE }]).client, 'a1')).toBeNull();
    await expect(readRunMatch(db([{ error: { code: '57014', message: 'boom' } }]).client, 'a1')).rejects.toMatchObject({ message: 'boom' });
  });
});

describe('readRunMatches', () => {
  it('returns an empty map without querying for no ids', async () => {
    const { client, selects } = db([]);
    expect((await readRunMatches(client, [])).size).toBe(0);
    expect(selects).toEqual([]);
  });

  it('keys by activity id and falls back on drift', async () => {
    const { client } = db([
      { error: MISSING('lane_source') },
      { data: [{ activity_id: 'a', workout_key: 'x', group_number: 1, ran_lane: 2 }, { activity_id: 'b', workout_key: 'y', group_number: null }] },
    ]);
    const m = await readRunMatches(client, ['a', 'b']);
    expect(m.get('a')?.ranLane).toBe(2);
    expect(m.get('b')?.workoutKey).toBe('y');
  });

  it('throws when the read failed; no table is an empty map', async () => {
    await expect(readRunMatches(db([{ error: { code: '57014', message: 'x' } }]).client, ['a'])).rejects.toMatchObject({ message: 'x' });
    expect((await readRunMatches(db([{ error: NO_TABLE }]).client, ['a'])).size).toBe(0);
  });
});

describe('readRunMatches of many runs', () => {
  const many = Array.from({ length: 250 }, (_, i) => `r${i}`);
  const client = (answer: (ids: string[], cols: string) => { data?: unknown; error?: unknown }) => {
    const asked: string[][] = [];
    return { asked, db: { from: () => ({ select: (cols: string) => ({ in: async (_c: string, ids: string[]) => { asked.push(ids); return { data: null, error: null, ...answer(ids, cols) }; } }) }) } as never };
  };
  const rows = (ids: string[]) => ({ data: ids.map((id) => ({ activity_id: id, workout_key: id, group_number: 1 })) });

  it('a hundred at a time, and every one is answered', async () => {
    const { asked, db: all } = client(rows);
    const found = await readRunMatches(all, many);
    expect(asked.map((ids) => ids.length)).toEqual([100, 100, 50]);
    expect([...found.keys()]).toEqual(many);
  });
  it('one part that was not read is no answer; an older table is read again whole', async () => {
    await expect(readRunMatches(client((ids) => (ids.includes('r120') ? { error: { code: '57014', message: 'x' } } : rows(ids))).db, many)).rejects.toMatchObject({ message: 'x' });
    const older = client((ids, cols) => (cols.includes('lane_source') ? { error: MISSING('lane_source') } : rows(ids)));
    expect((await readRunMatches(older.db, many)).size).toBe(250);
  });
});

describe('saveResolvedLane', () => {
  it('writes nothing without a stored match or when unchanged', async () => {
    const a = db([]);
    await saveResolvedLane(a.client, 'a', { lane: 1, source: 'pace' }, null);
    const b = db([]);
    await saveResolvedLane(b.client, 'a', { lane: 1, source: 'pace' }, { resolvedLane: 1, laneSource: 'pace' });
    expect(a.update).not.toHaveBeenCalled();
    expect(b.update).not.toHaveBeenCalled();
  });

  it('writes when the lane or source differs', async () => {
    const a = db([{}]);
    await saveResolvedLane(a.client, 'a', { lane: 2, source: 'watch' }, { resolvedLane: 1, laneSource: 'watch' });
    expect(a.update).toHaveBeenCalledWith({ resolved_lane: 2, lane_source: 'watch' });
  });
});
