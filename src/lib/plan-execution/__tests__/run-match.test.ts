import { describe, it, expect, vi } from 'vitest';
import { readRunMatch, readRunMatches, saveResolvedLane } from '../run-match';

type Result = { data?: unknown; error?: { code: string; message: string } | null };

/** A fake client that answers each select() in order and records the column lists asked for. */
function fakeClient(results: Result[]) {
  const selects: string[] = [];
  const updates: Array<{ patch: unknown; id: unknown }> = [];
  let i = 0;
  const next = () => results[Math.min(i++, results.length - 1)];
  const builder = (cols: string) => {
    selects.push(cols);
    const b: any = {
      eq: () => b,
      in: () => b,
      maybeSingle: () => Promise.resolve(next()),
      then: (res: (v: Result) => unknown) => Promise.resolve(next()).then(res),
    };
    return b;
  };
  const client = {
    from: () => ({
      select: builder,
      update: (patch: unknown) => ({ eq: (_c: string, id: unknown) => { updates.push({ patch, id }); return Promise.resolve({}); } }),
    }),
  };
  return { client: client as any, selects, updates };
}

const missing = (col: string) => ({ data: null, error: { code: '42703', message: `column ${col} does not exist` } });

describe('readRunMatch', () => {
  it('maps a full-shape row and nulls out-of-range lanes', async () => {
    const { client } = fakeClient([{ data: { workout_key: 'w1', group_number: 2, ran_lane: 3, resolved_lane: 7, lane_source: 'pace' }, error: null }]);
    expect(await readRunMatch(client, 'a1')).toEqual({ workoutKey: 'w1', groupNumber: 2, ranLane: 3, resolvedLane: null, laneSource: 'pace' });
  });

  it('falls back through older shapes while migrations are unpasted', async () => {
    const { client, selects } = fakeClient([missing('resolved_lane'), missing('ran_lane'), { data: { workout_key: 'w1', group_number: null }, error: null }]);
    expect(await readRunMatch(client, 'a1')).toEqual({ workoutKey: 'w1', groupNumber: null, ranLane: null, resolvedLane: null, laneSource: null });
    expect(selects).toEqual([
      'workout_key, group_number, ran_lane, resolved_lane, lane_source',
      'workout_key, group_number, ran_lane',
      'workout_key, group_number',
    ]);
  });

  it('returns null when there is no row', async () => {
    const { client } = fakeClient([{ data: null, error: null }]);
    expect(await readRunMatch(client, 'a1')).toBeNull();
  });

  it('throws on an unrelated error, without retrying', async () => {
    const { client, selects } = fakeClient([{ data: null, error: { code: '500', message: 'boom' } }]);
    await expect(readRunMatch(client, 'a1')).rejects.toMatchObject({ message: 'boom' });
    expect(selects).toHaveLength(1);
  });
});

describe('readRunMatches', () => {
  it('returns an empty map for no ids without querying', async () => {
    const { client, selects } = fakeClient([]);
    expect((await readRunMatches(client, [])).size).toBe(0);
    expect(selects).toHaveLength(0);
  });

  it('keys rows by activity id and falls back on a missing column', async () => {
    const { client, selects } = fakeClient([
      missing('lane_source'),
      { data: [{ activity_id: 'a1', workout_key: 'w1', group_number: 1, ran_lane: 2, resolved_lane: 1 }, { activity_id: 'a2', workout_key: 'w2', group_number: 3 }], error: null },
    ]);
    const m = await readRunMatches(client, ['a1', 'a2']);
    expect(selects[1]).toBe('activity_id, workout_key, group_number, ran_lane');
    expect(m.get('a1')).toMatchObject({ workoutKey: 'w1', ranLane: 2, resolvedLane: 1 });
    expect(m.get('a2')).toMatchObject({ workoutKey: 'w2', ranLane: null });
  });

  it('throws on a hard error: not read is not "no match"', async () => {
    const { client } = fakeClient([{ data: null, error: { code: '500', message: 'boom' } }]);
    await expect(readRunMatches(client, ['a1'])).rejects.toMatchObject({ message: 'boom' });
  });
});

describe('saveResolvedLane', () => {
  const stored = { resolvedLane: 2 as const, laneSource: 'pace' };

  it('writes nothing without a stored match row', async () => {
    const { client, updates } = fakeClient([]);
    await saveResolvedLane(client, 'a1', { lane: 1, source: 'watch' }, null);
    expect(updates).toHaveLength(0);
  });

  it('writes nothing when the lane and source are unchanged', async () => {
    const { client, updates } = fakeClient([]);
    await saveResolvedLane(client, 'a1', { lane: 2, source: 'pace' }, stored);
    expect(updates).toHaveLength(0);
  });

  it('writes when the lane or source differs', async () => {
    const { client, updates } = fakeClient([]);
    await saveResolvedLane(client, 'a1', { lane: 2, source: 'watch' }, stored);
    expect(updates).toEqual([{ patch: { resolved_lane: 2, lane_source: 'watch' }, id: 'a1' }]);
  });

  it('swallows a throwing client', async () => {
    const client = { from: () => ({ update: () => { throw new Error('x'); } }) } as any;
    await expect(saveResolvedLane(client, 'a1', { lane: 1, source: 'watch' }, stored)).resolves.toBeUndefined();
  });
});
