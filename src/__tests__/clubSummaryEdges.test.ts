import { beforeEach, describe, expect, it } from 'vitest';
import { HISTORY_WEEKS, loadClubSummary } from '@/lib/club/summary';

/**
 * Club v2 (Q-210) edge cases: an empty pack, a member who joined mid-week, and a
 * week with nothing to grade. The thread through all three is null vs 0: "no
 * session was due" must never read as "nobody ran". The main behaviour and the
 * staff/runner exposure rule live in clubSummary.test.ts.
 */

// Thursday 2026-12-17, 10:00 Israel. Plan week = Sun 12-13, activity week = Mon 12-14.
const NOW = new Date('2026-12-17T08:00:00Z');
const WEEK = '2026-12-13';
const LAST_WEEK = '2026-12-06';
const P1 = 'pack-1';
const P2 = 'pack-2';
const [SUN, MON, TUE, THU, FRI] = [0, 1, 2, 4, 5];

type Rows = Record<string, unknown[]>;
let rows: Rows = {};
let reads: string[] = [];

function chainFor(table: string): unknown {
  return new Proxy({}, {
    get(_t, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (prop === 'then') {
        return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
          Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve, reject);
      }
      return () => chainFor(table);
    },
  });
}
// No `rpc`: fetchWeeklyVolume falls back to its paged read of athlete_activities.
const db = { from(table: string) { reads.push(table); return chainFor(table); } } as never;

const load = (isStaff = false) => loadClubSummary(db, { isStaff, painEyes: async () => () => true }, NOW);

const member = (id: string, group_id: string | null, over: Record<string, unknown> = {}) =>
  ({ id, name: id, avatar_url: null, group_id, created_at: '2025-01-01T00:00:00Z', approved: true, ...over });
const session = (dayOfWeek: number, over: Record<string, unknown> = {}) => ({
  dayOfWeek, name: `Easy ${dayOfWeek}`,
  steps: [{ type: 'run', durationType: 'distance', durationValue: 10000 }], ...over,
});
const plan = (week: string, parsed_workouts: unknown) => ({ id: `plan-${week}`, status: 'pushed', week_start_date: week, parsed_workouts });
const weekOf = (...days: number[]) => ({ workouts: days.map((d) => session(d)) });
const run = (athlete_id: string, date: string) => ({
  id: `${athlete_id}-${date}`, athlete_id, start_time: `${date}T06:00:00Z`, distance: 10000, duration: 3000,
  moving_duration: 3000, average_pace: 300, average_hr: 140, activity_type: 'running',
});

type Summary = Awaited<ReturnType<typeof load>>;
const packPct = (s: Summary, packId: string) => s.adherence.byPack.find((p) => p.packId === packId)!.pct;

beforeEach(() => {
  reads = [];
  rows = { groups: [{ id: P1, name: 'Group 1' }, { id: P2, name: 'Group 2' }] };
});

describe('club summary: empty pack', () => {
  it('leaves a pack with no members out of every section, even with stale attendance', async () => {
    rows.athletes = [member('a1', P1)];
    rows.weekly_plans = [plan(WEEK, weekOf(MON))];
    rows.athlete_activities = [run('a1', '2026-12-14')];
    rows.pack_attendance = [
      { pack_id: P1, session_date: '2026-12-15', athlete_id: 'a1', status: 'present' },
      { pack_id: P2, session_date: '2026-12-15', athlete_id: 'gone', status: 'absent' },
    ];
    const s = await load(true);
    expect(s.packs.map((p) => p.id)).toEqual([P1]);
    for (const list of [
      s.adherence.byPack, s.km.byPack, s.attendance.sessions[0].byPack, s.painReports.byPack, s.members.byPack,
    ]) expect(list.map((p) => p.packId)).toEqual([P1]);
    expect(s.adherence.club.at(-1)).toBe(100);
  });

  it('treats a pack whose only member is not approved as empty', async () => {
    rows.athletes = [member('a1', P1), member('pending', P2, { approved: false })];
    const s = await load();
    expect(s.packs.map((p) => p.id)).toEqual([P1]);
    expect(s.members.total).toBe(1);
  });

  it('counts a member with no pack in the club totals only', async () => {
    rows.athletes = [member('a1', P1), member('loose', null)];
    rows.weekly_plans = [plan(WEEK, weekOf(MON))];
    rows.athlete_activities = [run('a1', '2026-12-14'), run('loose', '2026-12-14')];
    const s = await load();
    expect(s.members).toEqual({
      total: 2, active: 2, new: 0, byPack: [{ packId: P1, total: 1, active: 1, new: 0 }],
    });
    // Club km is the sum of the packs, so a pack-less runner's km is not in it.
    expect(s.km.club).toEqual({ current: 10, previous: 0 });
  });

  it('answers an empty club with zeros and nulls, without reading anyone’s runs or pain', async () => {
    rows.athletes = [];
    rows.weekly_plans = [plan(WEEK, weekOf(MON))];
    const s = await load(true);
    const blank = Array(HISTORY_WEEKS + 1);
    expect(s.packs).toEqual([]);
    expect(s.adherence.byPack).toEqual([]);
    expect(s.adherence.club).toEqual([...blank].map(() => null));
    expect(s.km).toEqual({ weeks: ['2026-12-07', '2026-12-14'], club: { current: 0, previous: 0 }, byPack: [], academy: { current: 0, previous: 0, members: 0, active: 0 } });
    expect(s.attendance.sessions).toEqual([]);
    expect(s.painReports).toEqual({
      total: 0, byPack: [], byArea: [], history: [...blank].map(() => 0), recurring: 0, reporters: [],
    });
    expect(s.members).toEqual({ total: 0, active: 0, new: 0, byPack: [] });
    expect(reads).not.toContain('athlete_activities');
    expect(reads).not.toContain('pain_reports');
  });

  it('moves a runner’s history with them when they were the last one in their pack', async () => {
    // The mover was in pack 2 last week; pack 2 is empty now, so pack 1 carries all of it.
    rows.athletes = [member('a1', P1), member('mover', P1)];
    rows.weekly_plans = [plan(LAST_WEEK, weekOf(MON))];
    rows.athlete_activities = [run('mover', '2026-12-07')];
    const s = await load();
    expect(s.packs.map((p) => p.id)).toEqual([P1]);
    expect(packPct(s, P1).at(-2)).toBe(50);
    expect(s.km.byPack).toEqual([{ packId: P1, current: 0, previous: 10 }]);
  });

  it('keeps a pack-less runner’s pain report in the total, under no pack', async () => {
    rows.athletes = [member('a1', P1), member('loose', null)];
    rows.pain_reports = [
      { id: 'p1', athlete_id: 'loose', area: 'knee', created_at: '2026-12-15T10:00:00Z', status: 'open' },
    ];
    const s = await load(true);
    expect(s.painReports.total).toBe(1);
    expect(s.painReports.byPack).toEqual([{ packId: P1, count: 0 }]);
    expect(s.painReports.reporters).toMatchObject([{ athleteId: 'loose', packId: null }]);
  });

  it('still counts members when every pack is empty', async () => {
    rows.athletes = [member('loose', null)];
    rows.weekly_plans = [plan(WEEK, weekOf(MON))];
    rows.athlete_activities = [run('loose', '2026-12-14')];
    const s = await load();
    expect(s.packs).toEqual([]);
    expect(s.adherence.club.at(-1)).toBeNull();
    expect(s.members).toEqual({ total: 1, active: 1, new: 0, byPack: [] });
  });

  it('gives a pack nobody took attendance for zeros, not a missing entry', async () => {
    rows.athletes = [member('a1', P1), member('b1', P2)];
    rows.pack_attendance = [{ pack_id: P1, session_date: '2026-12-15', athlete_id: 'a1', status: 'present' }];
    const s = await load(true);
    expect(s.attendance.sessions[0].byPack).toEqual([
      { packId: P1, present: 1, marked: 1, missed: [] },
      { packId: P2, present: 0, marked: 0, missed: [] },
    ]);
  });
});

describe('club summary: member joined mid-week', () => {
  const joinedTuesday = { created_at: '2026-12-15T09:00:00Z' };

  it('does not charge them for sessions before they joined, but does from the joining day on', async () => {
    rows.athletes = [member('a1', P1, joinedTuesday)];
    rows.weekly_plans = [plan(WEEK, weekOf(SUN, MON, TUE))];
    rows.athlete_activities = [run('a1', '2026-12-15')];
    expect(packPct(await load(), P1).at(-1)).toBe(100); // 1 of 1, not 1 of 3

    rows.athlete_activities = [];
    expect(packPct(await load(), P1).at(-1)).toBe(0); // Tuesday itself is theirs to miss
  });

  it('gives null, not 0, when every session so far was before they joined', async () => {
    rows.athletes = [member('a1', P1, joinedTuesday)];
    rows.weekly_plans = [plan(WEEK, weekOf(SUN, MON))];
    const s = await load();
    expect(packPct(s, P1).at(-1)).toBeNull();
    expect(s.adherence.club.at(-1)).toBeNull();
  });

  it('does not drag down the pack in this week or in weeks before they joined', async () => {
    rows.athletes = [member('a1', P1), member('a2', P1, joinedTuesday)];
    rows.weekly_plans = [plan(WEEK, weekOf(MON)), plan(LAST_WEEK, weekOf(MON))];
    rows.athlete_activities = [run('a1', '2026-12-14'), run('a1', '2026-12-07')];
    expect(packPct(await load(), P1).slice(-2)).toEqual([100, 100]);
  });

  it('counts as new from the plan week’s Sunday, not the day before', async () => {
    rows.athletes = [
      member('sat', P1, { created_at: '2026-12-12T09:00:00Z' }),
      member('sun', P1, { created_at: '2026-12-13T09:00:00Z' }),
      member('tue', P1, joinedTuesday),
      member('unknown', P1, { created_at: null }),
    ];
    const s = await load();
    expect(s.members.new).toBe(2);
    expect(s.members.byPack).toEqual([{ packId: P1, total: 4, active: 0, new: 2 }]);
  });

  it('weighs a joiner by the sessions that were theirs, next to a full-week teammate', async () => {
    rows.athletes = [member('a1', P1), member('a2', P1, joinedTuesday)];
    rows.weekly_plans = [plan(WEEK, weekOf(MON, TUE))];
    rows.athlete_activities = [run('a1', '2026-12-14'), run('a1', '2026-12-15')];
    expect(packPct(await load(), P1).at(-1)).toBe(67); // 2 of 3, not 2 of 4
  });

  it('counts someone who joined today as a member, with nothing due yet', async () => {
    rows.athletes = [member('a1', P1), member('b1', P2, { created_at: '2026-12-17T06:00:00Z' })];
    rows.weekly_plans = [plan(WEEK, weekOf(MON, THU))];
    rows.athlete_activities = [run('a1', '2026-12-14')];
    const s = await load();
    expect(packPct(s, P2).at(-1)).toBeNull();
    expect(s.adherence.club.at(-1)).toBe(100); // their pack stays out of the mean
    expect(s.members.byPack[1]).toEqual({ packId: P2, total: 1, active: 0, new: 1 });
  });

  it('grades only the rest of a past week they joined in the middle of', async () => {
    rows.athletes = [member('a1', P1, { created_at: '2026-12-08T09:00:00Z' })];
    rows.weekly_plans = [plan(LAST_WEEK, weekOf(MON, THU)), plan(WEEK, weekOf(MON))];
    rows.athlete_activities = [run('a1', '2026-12-10')];
    const s = await load();
    expect(packPct(s, P1).slice(-3)).toEqual([null, 100, 0]);
    expect(s.members.new).toBe(0); // joined last week, so not new this week
  });

  it('counts runs from before they joined in km and active, not in adherence', async () => {
    rows.athletes = [member('a1', P1, joinedTuesday)];
    rows.weekly_plans = [plan(WEEK, weekOf(MON))];
    rows.athlete_activities = [run('a1', '2026-12-14')];
    const s = await load();
    expect(s.km.byPack).toEqual([{ packId: P1, current: 10, previous: 0 }]);
    expect(s.members.active).toBe(1);
    expect(packPct(s, P1).at(-1)).toBeNull();
  });
});

describe('club summary: zero planned sessions', () => {
  beforeEach(() => { rows.athletes = [member('a1', P1), member('b1', P2), member('b2', P2)]; });

  it.each([
    ['no plan was published', []],
    ['the plan has no workouts', [plan(WEEK, { workouts: [] })]],
    ['the plan was never parsed', [plan(WEEK, null)]],
    ['every session is today or later', [plan(WEEK, weekOf(THU, FRI))]],
    ['every session is optional', [plan(WEEK, { workouts: [session(MON, { optional: true })] })]],
  ])('is null, not 0, when %s', async (_why, plans) => {
    rows.weekly_plans = plans;
    rows.athlete_activities = [run('a1', '2026-12-14')];
    const s = await load();
    expect(packPct(s, P1).at(-1)).toBeNull();
    expect(packPct(s, P2).at(-1)).toBeNull();
    expect(s.adherence.club.at(-1)).toBeNull();
    // The runs themselves still count.
    expect(s.km.club.current).toBe(10);
    expect(s.members.active).toBe(1);
  });

  it('is 0 when a session was due and nobody ran it', async () => {
    rows.weekly_plans = [plan(WEEK, weekOf(MON))];
    const s = await load();
    expect(packPct(s, P1).at(-1)).toBe(0);
    expect(s.adherence.club.at(-1)).toBe(0);
  });

  it('keeps a pack with nothing planned out of the club mean', async () => {
    // Pack 2 is the bigger one: counted as 0 it would pull the club to 33.
    rows.weekly_plans = [plan(WEEK, { group1: weekOf(MON), group2: { workouts: [] } })];
    rows.athlete_activities = [run('a1', '2026-12-14')];
    const s = await load();
    expect(packPct(s, P1).at(-1)).toBe(100);
    expect(packPct(s, P2).at(-1)).toBeNull();
    expect(s.adherence.club.at(-1)).toBe(100);
  });

  it('leaves a gap for the one unplanned week and keeps its neighbour', async () => {
    rows.weekly_plans = [plan(LAST_WEEK, weekOf(MON))];
    rows.athlete_activities = [run('a1', '2026-12-07')];
    const s = await load();
    expect(s.adherence.weeks.slice(-2)).toEqual([LAST_WEEK, WEEK]);
    expect(packPct(s, P1).slice(-3)).toEqual([null, 100, null]);
  });
});
