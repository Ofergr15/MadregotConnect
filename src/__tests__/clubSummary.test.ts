import { describe, expect, it, beforeEach } from 'vitest';

/**
 * Club v2 (Q-210). The exposure rule, owner-approved 2026-12-18: pain-report
 * reporter names reach a staff caller only; a runner sees counts. The names must
 * not be in a runner's response at all — not trimmed on the client.
 *
 * Also pinned: the two week anchors (adherence on the Sunday plan week, km on the
 * Monday activity week from fetchWeeklyVolume) and that weekly_km_snapshots is
 * never read.
 */

type Op = { table: string; calls: Array<[string, unknown[]]> };
let ops: Op[] = [];

// Thursday 2026-12-17, 10:00 Israel. Plan week = Sun 12-13, activity week = Mon 12-14.
const NOW = new Date('2026-12-17T08:00:00Z');
const P1 = 'pack-1';
const P2 = 'pack-2';

const ATHLETES = [
  { id: 'a1', name: 'נועה', avatar_url: null, group_id: P1, created_at: '2025-01-01T00:00:00Z', approved: true, is_academy: true },
  { id: 'a2', name: 'רון', avatar_url: null, group_id: P1, created_at: '2026-12-14T09:00:00Z', approved: true },
  { id: 'a3', name: 'שירה', avatar_url: null, group_id: P2, created_at: '2025-01-01T00:00:00Z', approved: true },
];
const PLAN = {
  id: 'plan', status: 'pushed', week_start_date: '2026-12-13',
  parsed_workouts: { workouts: [{ dayOfWeek: 1, name: 'Easy', steps: [{ type: 'run', durationType: 'distance', durationValue: 10000 }] }] },
};

function rowsFor(op: Op): unknown[] {
  switch (op.table) {
    case 'athletes': return ATHLETES;
    case 'groups': return [{ id: P1, name: 'Group 1' }, { id: P2, name: 'Group 2' }];
    case 'weekly_plans': return [PLAN];
    case 'athlete_activities': return [
      { id: 'r1', athlete_id: 'a1', start_time: '2026-12-14T06:00:00Z', distance: 10000, duration: 3000, moving_duration: 3000, average_pace: 300, average_hr: 140, activity_type: 'running' },
      { id: 'r3', athlete_id: 'a1', start_time: '2026-12-17T06:00:00Z', distance: 3000, duration: 900, moving_duration: 900, average_pace: 300, average_hr: 140, activity_type: 'running' },
      { id: 'r2', athlete_id: 'a1', start_time: '2026-12-08T06:00:00Z', distance: 8000, duration: 2400, moving_duration: 2400, average_pace: 300, average_hr: 140, activity_type: 'running' },
    ];
    case 'pain_reports': return [
      { id: 'p1', athlete_id: 'a1', area: 'knee', created_at: '2026-12-16T10:00:00Z', status: 'open' },
      { id: 'p2', athlete_id: 'a3', area: 'calf', created_at: '2026-12-15T10:00:00Z', status: 'open' },
      { id: 'p0', athlete_id: 'a1', area: 'knee', created_at: '2026-12-02T10:00:00Z', status: 'resolved' },
    ];
    case 'pack_attendance': return [
      { pack_id: P1, session_date: '2026-12-15', athlete_id: 'a1', status: 'present' },
      { pack_id: P1, session_date: '2026-12-15', athlete_id: 'a2', status: 'absent' },
    ];
    default: return [];
  }
}

function chainFor(record: Op) {
  return new Proxy({}, {
    get(_t, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (prop === 'then') {
        return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
          Promise.resolve({ data: rowsFor(record), error: null }).then(resolve, reject);
      }
      return (...args: unknown[]) => {
        record.calls.push([prop as string, args]);
        return chainFor(record);
      };
    },
  });
}

// No `rpc`: fetchWeeklyVolume falls back to its paged read of athlete_activities.
const supabase = {
  from(table: string) {
    const record: Op = { table, calls: [] };
    ops.push(record);
    return chainFor(record);
  },
} as never;

const { loadClubSummary } = await import('@/lib/club/summary');

describe('club summary', () => {
  beforeEach(() => { ops = []; });

  it('gives staff the pain reporters, newest first', async () => {
    const s = await loadClubSummary(supabase, { isStaff: true, painEyes: async () => () => true }, NOW);
    expect(s.painReports.reporters?.map((r) => r.name)).toEqual(['נועה', 'שירה']);
    expect(s.attendance.sessions[0].byPack.find((p) => p.packId === P1)?.missed).toEqual([{ athleteId: 'a2', name: 'רון' }]);
  });

  it('gives a runner counts only — no reporter name or id anywhere in the payload', async () => {
    const s = await loadClubSummary(supabase, { isStaff: false }, NOW);
    expect(s.painReports.reporters).toBeNull();
    expect(s.painReports.total).toBe(2);
    expect(s.painReports.byPack).toEqual([{ packId: P1, count: 1 }, { packId: P2, count: 1 }]);
    expect(s.painReports.recurring).toBe(1);
    expect(s.attendance.sessions[0].byPack.every((p) => p.missed === null)).toBe(true);
    const json = JSON.stringify(s);
    for (const a of ATHLETES) {
      expect(json).not.toContain(a.name);
      expect(json).not.toContain(`"${a.id}"`);
    }
    // The counts the runner does see are the same ones staff see.
    const staff = await loadClubSummary(supabase, { isStaff: true, counts: true, painEyes: async () => () => true }, NOW);
    const { historyAcademy, areasAllWeeks, ...seen } = staff.painReports;
    expect({ ...s.painReports, reporters: null }).toEqual({ ...seen, reporters: null });
    // Staff alone: the academy's share of each week, and the areas over all the weeks.
    const asked = await loadClubSummary(supabase, { isStaff: false, counts: true }, NOW);
    const notAsked = await loadClubSummary(supabase, { isStaff: true, painEyes: async () => () => true }, NOW);
    for (const x of [s, asked, notAsked]) {
      expect(x.painReports).not.toHaveProperty('historyAcademy');
      expect(x.painReports).not.toHaveProperty('areasAllWeeks');
      expect(x.adherence).not.toHaveProperty('parts');
    }
    expect(historyAcademy).toEqual([0, 0, 0, 0, 0, 0, 1, 0, 1]);
    expect(historyAcademy).toHaveLength(staff.painReports.history.length);
    expect(areasAllWeeks).toEqual([{ area: 'knee', count: 2 }, { area: 'calf', count: 1 }]);
    const mine = staff.adherence.parts?.find((p) => p.packId === P1);
    expect(mine?.planned).toHaveLength(staff.adherence.weeks.length);
    // a1 is in the academy, so only a2 is counted for the pack.
    expect([mine?.done.at(-1), mine?.planned.at(-1)]).toEqual([0, 1]);
  });

  it('keys adherence on the Sunday plan week and km on the Monday activity week', async () => {
    const s = await loadClubSummary(supabase, { isStaff: false }, NOW);
    expect(s.planWeek).toBe('2026-12-13');
    expect(s.activityWeek).toBe('2026-12-14');
    expect(s.adherence.weeks).toHaveLength(9);
    expect(s.adherence.weeks.at(-1)).toBe('2026-12-13');
    expect(s.km.weeks).toEqual(['2026-12-07', '2026-12-14']);
    expect(s.km.byPack.find((p) => p.packId === P1)).toEqual({ packId: P1, current: 13, previous: 8 });
    // Monday's session: a1 ran it, a2 joined that day and didn't → 50% for pack 1.
    expect(s.adherence.byPack.find((p) => p.packId === P1)?.pct.at(-1)).toBe(50);
    expect(ops.some((o) => o.table === 'weekly_km_snapshots')).toBe(false);
  });

  it('counts members, active this activity week and new this plan week', async () => {
    const s = await loadClubSummary(supabase, { isStaff: false }, NOW);
    expect(s.members).toMatchObject({ total: 3, active: 1, new: 1 });
    expect(s.members.byPack.find((p) => p.packId === P1)).toEqual({ packId: P1, total: 2, active: 1, new: 1 });
  });

  it('gives the viewer their own pack rank, ran-today and the academy split, with no names', async () => {
    const s = await loadClubSummary(supabase, { isStaff: false, athleteId: 'a2' }, NOW);
    expect(s.mine).toEqual({ packId: P1, packName: expect.any(String), rank: 1, packsRanked: 2, ranToday: false, packRanToday: null, packSize: 2 });
    // One academy member: a total of one person is withheld.
    expect(s.km.academy).toBeNull();
    const other = await loadClubSummary(supabase, { isStaff: false, athleteId: 'a3' }, NOW);
    expect(other.mine).toMatchObject({ packId: P2, rank: 2, ranToday: false, packRanToday: null, packSize: 1 });
    const runner = await loadClubSummary(supabase, { isStaff: false, athleteId: 'a1' }, NOW);
    expect(runner.mine?.ranToday).toBe(true);
    const json = JSON.stringify(runner);
    for (const a of ATHLETES) expect(json).not.toContain(a.name as string);
  });

  it('has no mine block without a verified athlete or for one outside the club', async () => {
    expect((await loadClubSummary(supabase, { isStaff: false }, NOW)).mine).toBeNull();
    expect((await loadClubSummary(supabase, { isStaff: false, athleteId: 'nobody' }, NOW)).mine).toBeNull();
  });

  it('gives the own-pack ran-today count and the academy total once more than two people are in them', async () => {
    const extra = ['a4', 'a5'].map((id) => ({ id, name: id, avatar_url: null, group_id: P1, created_at: '2025-01-01T00:00:00Z', approved: true, is_academy: true }));
    ATHLETES.push(...extra);
    try {
      const s = await loadClubSummary(supabase, { isStaff: false, athleteId: 'a2' }, NOW);
      expect(s.mine).toMatchObject({ packSize: 4, packRanToday: 1 });
      expect(s.km.academy).toEqual({ current: 13, previous: 8, members: 3, active: 1 });
    } finally { ATHLETES.length -= extra.length; }
  });
});
