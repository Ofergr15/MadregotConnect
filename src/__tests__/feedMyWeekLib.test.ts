import { describe, it, expect, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { weekDays, toEvent, callerPack, packWeek, nextEvents, MY_WEEK_FEATURE } from '@/lib/feed/my-week';
import type { ParsedWorkout } from '@/lib/ai/types';
import { PackLaneUnknownError } from '@/lib/groups/pack-lane';

/**
 * lib/feed/my-week directly. feedMyWeek.test.ts drives the route with callerPack / packWeek /
 * nextEvents mocked; these run the real functions over a chainable Supabase stub.
 */

type Result = { data?: unknown; error?: { message: string; code?: string } | null };
/** Chainable stub: every filter returns the chain, which is awaitable; maybeSingle/limit resolve `result`. */
const db = (result: Result, byTable: Record<string, Result> = {}) => {
  const calls: { method: string; args: unknown[] }[] = [];
  const c: Record<string, unknown> = {};
  const rec = (method: string, ret: () => unknown) => (...args: unknown[]) => {
    calls.push({ method, args });
    return ret();
  };
  for (const m of ['select', 'eq', 'is', 'in', 'or', 'order']) c[m] = rec(m, () => c);
  c.maybeSingle = rec('maybeSingle', async () => ({ error: null, ...result }));
  c.limit = rec('limit', async () => ({ error: null, ...result }));
  const from = vi.fn((t: string) => (byTable[t] ? done(byTable[t]) : c));
  return { client: { from } as unknown as SupabaseClient, from, calls, args: (m: string) => calls.filter((x) => x.method === m).map((x) => x.args) };
};

/** Every call returns the chain; awaited, it is `result`. */
function done(result: Result): unknown {
  const p: unknown = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ error: null, ...result }).then(ok) : () => p) });
  return p;
}

const w = (over: Partial<ParsedWorkout>): ParsedWorkout => ({ dayOfWeek: 0, name: '', steps: [], ...over } as ParsedWorkout);

describe('MY_WEEK_FEATURE', () => {
  it('is the feature flag key', () => expect(MY_WEEK_FEATURE).toBe('feed_my_week'));
});

describe('weekDays', () => {
  it('sorts by day, dates each off the Sunday anchor and marks today', () => {
    const out = weekDays('2026-12-13', [w({ dayOfWeek: 3, name: 'b' }), w({ dayOfWeek: 0, name: 'a' })], '2026-12-16');
    expect(out).toEqual([
      { date: '2026-12-13', dayOfWeek: 0, title: 'a', why: null, isToday: false },
      { date: '2026-12-16', dayOfWeek: 3, title: 'b', why: null, isToday: true },
    ]);
  });

  it('prefers workoutName over name, falls back to empty', () => {
    const out = weekDays('2026-12-13', [w({ dayOfWeek: 1, name: 'n', workoutName: 'wn' }), w({ dayOfWeek: 2, name: '' })], 'x');
    expect(out.map((d) => d.title)).toEqual(['wn', '']);
  });

  it('trims the description into why; blank or non-string is null', () => {
    const out = weekDays('2026-12-13', [
      w({ dayOfWeek: 0, description: '  pace work ' }),
      w({ dayOfWeek: 1, description: '   ' }),
      w({ dayOfWeek: 2, description: 5 as unknown as string }),
    ], 'x');
    expect(out.map((d) => d.why)).toEqual(['pace work', null, null]);
  });

  it('drops days outside 0..6 and non-integers', () => {
    const out = weekDays('2026-12-13', [
      w({ dayOfWeek: -1 }), w({ dayOfWeek: 7 }), w({ dayOfWeek: 1.5 }), w({ dayOfWeek: NaN }), w({ dayOfWeek: 6, name: 'sat' }),
    ], 'x');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ dayOfWeek: 6, date: '2026-12-19', title: 'sat' });
  });

  it('does not reorder the caller array', () => {
    const input = [w({ dayOfWeek: 4 }), w({ dayOfWeek: 1 })];
    weekDays('2026-12-13', input, 'x');
    expect(input.map((x) => x.dayOfWeek)).toEqual([4, 1]);
  });

  it('empty plan → empty list', () => expect(weekDays('2026-12-13', [], '2026-12-13')).toEqual([]));
});

describe('toEvent', () => {
  it('maps snake case and cuts start_time to HH:MM', () => {
    expect(toEvent({ id: 'e', kind: 'race', name: 'R', date: '2026-12-20', end_date: '2026-12-21', start_time: '07:30:00', location: 'TLV', status: 'published' }))
      .toEqual({ id: 'e', kind: 'race', name: 'R', date: '2026-12-20', endDate: '2026-12-21', startTime: '07:30', location: 'TLV' });
  });

  it('missing optional fields become null', () => {
    expect(toEvent({ id: 'e', kind: 'social', name: 'S', date: '2026-12-20' }))
      .toEqual({ id: 'e', kind: 'social', name: 'S', date: '2026-12-20', endDate: null, startTime: null, location: null });
  });
});

describe('callerPack', () => {
  it('reads the caller athlete row and returns the pack with its 1-based index', async () => {
    const s = db({ data: { group_id: 'g2', groups: { id: 'g2', name: 'Group B' } } });
    expect(await callerPack(s.client, 'me')).toEqual({ id: 'g2', name: 'Group B', groupIndex: 2 });
    expect(s.from).toHaveBeenCalledWith('athletes');
    expect(s.args('eq')).toEqual([['id', 'me']]);
  });

  it('accepts the embedded group as an array', async () => {
    const s = db({ data: { groups: [{ id: 'g3', name: 'group 3' }] } });
    expect(await callerPack(s.client, 'me')).toEqual({ id: 'g3', name: 'group 3', groupIndex: 3 });
  });

  it('an unrecognised pack name gets index 0', async () => {
    const s = db({ data: { groups: { id: 'gx', name: 'Beginners' } } });
    expect(await callerPack(s.client, 'me')).toEqual({ id: 'gx', name: 'Beginners', groupIndex: 0 });
  });

  it('no athlete row, no group, or an empty array → null', async () => {
    expect(await callerPack(db({ data: null }).client, 'me')).toBeNull();
    expect(await callerPack(db({ data: { groups: null } }).client, 'me')).toBeNull();
    expect(await callerPack(db({ data: { groups: [] } }).client, 'me')).toBeNull();
    expect(await callerPack(db({ data: { groups: { name: 'Group A' } } }).client, 'me')).toBeNull();
  });

  it('not read is not "in no pack"', async () => {
    await expect(callerPack(db({ data: null, error: { message: 'boom' } }).client, 'me')).rejects.toThrow('boom');
  });
});

describe('packWeek', () => {
  const plan = { parsed_workouts: { group1: { workouts: [w({ dayOfWeek: 0, name: 'g1' })] }, group2: { workouts: [w({ dayOfWeek: 1, name: 'g2' })] } } };

  const goal = (id: string, name: string, marathonGoal: string | null) => ({ id, name, pace_profile: { marathonGoal } });
  // No number in any name: which list is whose is by the marathon goal.
  const packs = { athletes: { data: [] }, groups: { data: [goal('slow', 'הצבים', 'SUB 2:45'), goal('mid', 'השועלים', 'SUB 2:35'), goal('fast', 'הארנבות', 'SUB 2:30')] } };

  it('queries the club plan for the Sunday plan week, latest first, live statuses only', async () => {
    const s = db({ data: [plan] }, packs);
    const out = await packWeek(s.client, '2026-12-16', 'mid');
    expect(out.weekStart).toBe('2026-12-13');
    expect(out.workouts.map((x) => x.name)).toEqual(['g2']);
    expect(s.from).toHaveBeenCalledWith('weekly_plans');
    expect(s.args('is')).toEqual([['athlete_id', null]]);
    expect(s.args('eq')).toEqual([['week_start_date', '2026-12-13']]);
    expect(s.args('in')).toEqual([['status', ['pushed', 'partial']]]);
    expect(s.args('order')).toEqual([['created_at', { ascending: false }]]);
    expect(s.args('limit')).toEqual([[1]]);
  });

  it('each pack its own, and never pack 1 when it is not known whose', async () => {
    const out = await packWeek(db({ data: [plan] }, packs).client, '2026-12-16', 'fast');
    expect(out.workouts.map((x) => x.name)).toEqual(['g1']);
    const unclear = { ...packs, groups: { data: [goal('a', 'הארנבות', null), goal('b', 'השועלים', null)] } };
    await expect(packWeek(db({ data: [plan] }, unclear).client, '2026-12-16', 'b')).rejects.toBeInstanceOf(PackLaneUnknownError);
  });

  it('no plan → no workouts but still the week start; not read is an error', async () => {
    expect(await packWeek(db({ data: [] }).client, '2026-12-13', 'mid')).toEqual({ weekStart: '2026-12-13', workouts: [] });
    await expect(packWeek(db({ data: null, error: { message: 'boom' } }).client, '2026-12-19', 'mid')).rejects.toThrow('boom');
  });
});

describe('nextEvents', () => {
  const ev = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'race', name: id, date: '2026-12-20', start_time: null, location: null, ...over });

  it('asks for events still on from today, by date, and maps the first n', async () => {
    const s = db({ data: [ev('a', { start_time: '06:15:00' }), ev('b'), ev('c')] });
    const out = await nextEvents(s.client, '2026-12-18', false);
    expect(out?.map((e) => e.id)).toEqual(['a', 'b']);
    expect(out?.[0].startTime).toBe('06:15');
    expect(s.from).toHaveBeenCalledWith('events');
    expect(s.args('or')).toEqual([['end_date.gte.2026-12-18,and(end_date.is.null,date.gte.2026-12-18)']]);
    expect(s.args('order')).toEqual([['date', { ascending: true }]]);
    expect(s.args('limit')).toEqual([[20]]);
  });

  it('members do not see drafts or future-scheduled events; staff do', async () => {
    const rows = [ev('draft', { status: 'draft' }), ev('later', { status: 'scheduled', publish_at: '2999-01-01T00:00:00Z' }), ev('pub', { status: 'published' }), ev('old', { status: 'scheduled', publish_at: '2000-01-01T00:00:00Z' })];
    expect((await nextEvents(db({ data: rows }).client, '2026-12-18', false, 5))?.map((e) => e.id)).toEqual(['pub', 'old']);
    expect((await nextEvents(db({ data: rows }).client, '2026-12-18', true, 5))?.map((e) => e.id)).toEqual(['draft', 'later', 'pub', 'old']);
  });

  it('the output never carries pending or status', async () => {
    const [e] = (await nextEvents(db({ data: [ev('a', { pending: { name: 'x' }, status: 'published' })] }).client, '2026-12-18', true, 1)) ?? [];
    expect(Object.keys(e).sort()).toEqual(['date', 'endDate', 'id', 'kind', 'location', 'name', 'startTime']);
  });

  it('a failed read is null, not "no events"; no table yet and null data → []', async () => {
    expect(await nextEvents(db({ data: null, error: { message: 'down' } }).client, '2026-12-18', false)).toBeNull();
    expect(await nextEvents(db({ data: null, error: { code: '42P01', message: 'no table' } }).client, '2026-12-18', false)).toEqual([]);
    expect(await nextEvents(db({ data: null }).client, '2026-12-18', false)).toEqual([]);
  });

  it('n = 0 → []', async () => {
    expect(await nextEvents(db({ data: [ev('a')] }).client, '2026-12-18', false, 0)).toEqual([]);
  });
});
