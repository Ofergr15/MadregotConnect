import { describe, expect, it } from 'vitest';
import { loadNotRun } from '../not-run-server';

type Res = { data: unknown; error: unknown };

/** A chainable stand-in for a supabase query: every method returns itself, awaiting yields the result. */
function query(res: Res, log?: Array<[string, unknown[]]>, table?: string) {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'or', 'gte', 'lt', 'range']) {
    q[m] = (...a: unknown[]) => { log?.push([`${table}.${m}`, a]); return q; };
  }
  q.then = (ok: (r: Res) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(res).then(ok, bad);
  return q;
}

function fakeDb(tables: Record<string, Res>, log?: Array<[string, unknown[]]>) {
  return { from: (t: string) => query(tables[t], log, t) } as never;
}

// Thursday 2026-12-17 → the activity week (Monday) is 2026-12-14.
const NOW = new Date('2026-12-17T10:00:00Z');
const G1 = '11111111-1111-4111-8111-111111111111';
const G2 = '22222222-2222-4222-8222-222222222222';

const members = [
  { id: 'a1', name: 'Runner A', group_id: G1 },
  { id: 'a2', name: 'Runner B', group_id: G1 },
  { id: 'a3', name: 'Runner C', group_id: G2 },
  { id: 'a4', name: null, group_id: null },
];
const groups = [{ id: G1, name: 'Group 1' }, { id: G2, name: 'Group 2' }];

describe('loadNotRun', () => {
  it('names who has no run this activity week and ignores a run from before Monday', async () => {
    const runs = [
      { athlete_id: 'a1', start_time: '2026-12-15T06:00:00Z' }, // this week
      { athlete_id: 'a2', start_time: '2026-12-13T06:00:00Z' }, // Sunday: the previous activity week
    ];
    const db = fakeDb({ athletes: { data: members, error: null }, groups: { data: groups, error: null }, athlete_activities: { data: runs, error: null } });
    const out = await loadNotRun(db, { kind: 'all' }, NOW);
    expect(out.weekStart).toBe('2026-12-14');
    expect(out.total).toEqual({ members: 4, notRun: 3 });
    const g1 = out.groups.find((g) => g.groupId === G1)!;
    expect(g1.people.map((p) => p.id)).toEqual(['a2']);
    // a2's last run is still reported (the lookback reaches before Monday).
    expect(g1.people[0].lastRunDate).toBe('2026-12-13');
    const none = out.groups.find((g) => g.groupId === null)!;
    expect(none.people[0].name).toBe('—');
  });

  it('asks for runs from Monday minus the lookback up to the next Monday', async () => {
    const log: Array<[string, unknown[]]> = [];
    const db = fakeDb({ athletes: { data: [], error: null }, groups: { data: [], error: null }, athlete_activities: { data: [], error: null } }, log);
    await loadNotRun(db, { kind: 'all' }, NOW);
    expect(log).toContainEqual(['athlete_activities.gte', ['start_time', '2026-10-15T00:00:00Z']]);
    expect(log).toContainEqual(['athlete_activities.lt', ['start_time', '2026-12-21T00:00:00Z']]);
  });

  it('applies the pack filter', async () => {
    const db = fakeDb({ athletes: { data: members, error: null }, groups: { data: groups, error: null }, athlete_activities: { data: [], error: null } });
    const out = await loadNotRun(db, { kind: 'group', id: G2 }, NOW);
    expect(out.total).toEqual({ members: 1, notRun: 1 });
  });

  it('throws on a failed read rather than reporting that everyone ran', async () => {
    const boom = { message: 'db down' };
    await expect(loadNotRun(fakeDb({ athletes: { data: null, error: boom }, groups: { data: [], error: null }, athlete_activities: { data: [], error: null } }), { kind: 'all' }, NOW)).rejects.toBe(boom);
    await expect(loadNotRun(fakeDb({ athletes: { data: [], error: null }, groups: { data: null, error: boom }, athlete_activities: { data: [], error: null } }), { kind: 'all' }, NOW)).rejects.toBe(boom);
    await expect(loadNotRun(fakeDb({ athletes: { data: [], error: null }, groups: { data: [], error: null }, athlete_activities: { data: null, error: boom } }), { kind: 'all' }, NOW)).rejects.toBe(boom);
  });
});
