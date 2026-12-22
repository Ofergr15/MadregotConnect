import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { easyPaceOf, packEasyPace, packRank, packWindow, packWindowLabels, type PackMember, type PackRun } from '@/lib/profile/pack-standing';
import { COACH_ID } from '@/lib/constants';
import { clearYouthCache } from '@/lib/youth/world';
import { addDaysToDateStr, israelToday } from '@/lib/utils';

/**
 * Profile v5, דבוקה (CLAUDE.md "Recorded exposure change, 2026-12-19"): own pack only, the
 * member's own place plus counts, unnamed dots, and anyone hiding pace out of both.
 */

// The real self-or-staff gate runs; only the session and the DB are faked.
let user: Record<string, unknown> | null = null;
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => (user ? { ok: true, user } : { ok: false, status: 401, error: 'Missing bearer token' }),
  authError: (r: { status: number; error: string }) => Response.json({ error: r.error }, { status: r.status }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
const member = (athleteId: string) => ({ email: `${athleteId}@x`, isSuperUser: false, canApprove: false, isStaff: false, athleteId, role: 'runner', isCoreRunner: false });
const SELF = member('a1');
const OTHER = member('a2');
const STAFF = { ...member('c1'), role: 'coach', isStaff: true };


let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const rank = await import('@/app/api/athletes/[id]/pack-rank/route');
const strip = await import('@/app/api/athletes/[id]/pack-easy-pace/route');
const get = (mod: typeof rank, path: string, id = 'a1') =>
  mod.GET(new Request(`http://x/api/athletes/${id}/${path}`, { headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id }) });

const today = '2026-12-16';
const W = packWindow(today, 'month');
const m = (id: string, o: Partial<PackMember> = {}): PackMember => ({ id, name: `שם ${id} משפחה`, defaultHiddenFields: [], leaderboardOptOut: false, ...o });
let seq = 0;
// `pace` sec/km over `km` km on `day`.
const r = (athleteId: string, km: number, day = '2026-12-10', pace = 300, o: Partial<PackRun> = {}): PackRun =>
  ({ id: `r${++seq}`, athleteId, startTime: `${day}T0${seq % 9}:00:00+00:00`, activityType: 'running', distance: km * 1000, duration: km * pace, ...o });

describe('packWindow', () => {
  it('month = 4 Monday weeks ending this week, and the same span before', () => {
    expect(W).toMatchObject({ from: '2026-11-23', to: today, previousFrom: '2026-10-26', previousTo: '2026-11-22', weeks: 4 });
    expect(packWindowLabels(W)).toEqual({ rangeLabel: '23.11-16.12', weekTicks: ['23.11', '14.12'] });
  });
});

describe('packRank', () => {
  const members = [m('a1'), m('b'), m('c'), m('d'), m('hider', { defaultHiddenFields: ['pace'] })];
  const runs = [r('a1', 20), r('b', 30), r('c', 20), r('d', 10), r('hider', 99), r('a1', 5, '2026-11-01'), r('b', 1, '2026-11-01')];
  it('own place, ties share a rank, gaps up and down, leader and median are numbers', () => {
    const out = packRank({ viewerId: 'a1', members, runs, metric: 'km', window: W });
    expect(out).toEqual({
      members: 4,
      me: { rank: 2, value: 20, previousRank: 1, toNext: 10, toBelow: 10 },
      leader: 30,
      leaderName: 'שם b',
      median: 20,
    });
  });
  it('HIDDEN PACE: a teammate who hides pace is not counted, not the leader, not in the median', () => {
    const out = packRank({ viewerId: 'a1', members, runs, metric: 'km', window: W });
    expect(out.leader).not.toBe(99);
    expect(out.members).toBe(4);
  });
  it('the hider still sees their own place in their own answer', () => {
    const out = packRank({ viewerId: 'hider', members, runs, metric: 'km', window: W });
    expect(out.me).toMatchObject({ rank: 1, value: 99 });
    expect(out.members).toBe(5);
  });
  it('the leader is unnamed when off the boards, or when two share the top', () => {
    expect(packRank({ viewerId: 'a1', members: [m('a1'), m('b', { leaderboardOptOut: true })], runs: [r('a1', 5), r('b', 9)], metric: 'km', window: W }).leaderName).toBeNull();
    expect(packRank({ viewerId: 'a1', members: [m('a1'), m('b'), m('c')], runs: [r('a1', 5), r('b', 9), r('c', 9)], metric: 'km', window: W }).leaderName).toBeNull();
  });
  it('runs metric counts runs; a Strava twin counts once', () => {
    const twin = r('a1', 10, '2026-12-11');
    const out = packRank({ viewerId: 'a1', members: [m('a1')], runs: [twin, { ...twin, id: 'twin' }, r('a1', 5, '2026-12-12')], metric: 'runs', window: W });
    expect(out.me.value).toBe(2);
    expect(out.me.toNext).toBeNull();
    expect(out.me.toBelow).toBeNull();
  });
  it('never a pace or a teammate name next to a value', () => {
    const out = packRank({ viewerId: 'a1', members, runs, metric: 'km', window: W });
    expect(JSON.stringify(out)).not.toMatch(/pace|rows|"name"/i);
  });
});

describe('packEasyPace', () => {
  const two = (id: string, pace: number, o: Partial<PackRun> = {}) => [r(id, 8, '2026-12-08', pace, o), r(id, 8, '2026-12-10', pace, o)];
  it('easy pace needs two easy runs; quality-matched, hidden, treadmill and short runs are out', () => {
    expect(easyPaceOf([r('x', 8)])).toBeNull();
    expect(easyPaceOf([...two('x', 300), r('x', 8, '2026-12-11', 240, { notEasy: true }), r('x', 8, '2026-12-12', 200, { paceHidden: true }),
      r('x', 8, '2026-12-13', 200, { activityType: 'treadmill_running' }), r('x', 2, '2026-12-13', 200)])).toBe(300);
  });
  it('unnamed sorted dots of teammates; min/max/median include me; faster count', () => {
    const members = [m('a1'), m('b'), m('c'), m('d')];
    const runs = [...two('a1', 312), ...two('b', 340), ...two('c', 291), ...two('d', 318)];
    expect(packEasyPace({ viewerId: 'a1', members, runs, window: W })).toEqual({ dots: [291, 318, 340], min: 291, max: 340, median: 315, me: 312, fasterCount: 1 });
  });
  it('HIDDEN PACE: a teammate who hides pace is no dot and moves no statistic', () => {
    const members = [m('a1'), m('b'), m('c'), m('d'), m('hider', { defaultHiddenFields: ['pace', 'heart_rate'] })];
    const runs = [...two('a1', 312), ...two('b', 340), ...two('c', 291), ...two('d', 318), ...two('hider', 200)];
    const out = packEasyPace({ viewerId: 'a1', members, runs, window: W });
    expect(out.dots).toEqual([291, 318, 340]);
    expect(out.min).toBe(291);
    expect(out.fasterCount).toBe(1);
  });
  it('fewer than 3 teammates with a pace: no strip', () => {
    const out = packEasyPace({ viewerId: 'a1', members: [m('a1'), m('b'), m('c')], runs: [...two('a1', 300), ...two('b', 310), ...two('c', 320)], window: W });
    expect(out.dots).toEqual([]);
    expect(out.median).toBeNull();
  });
});

describe('the routes', () => {
  const day = () => addDaysToDateStr(israelToday(), -1);
  beforeEach(() => {
    user = null;
    clearYouthCache();
    db = createMemoryDb({
      schema: {
        athletes: ['id', 'coach_id', 'group_id', 'name', 'status', 'approved', 'is_test_account', 'default_hidden_fields', 'leaderboard_opt_out', 'is_youth'],
        groups: ['id', 'name'],
        athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type', 'distance', 'duration'],
        feed_items: ['activity_id', 'payload'],
        activity_plan_matches: ['activity_id', 'weekly_plan_id', 'workout_key', 'group_number'],
        weekly_plans: ['id', 'parsed_workouts'],
      },
    });
    const a = (id: string, group: string, o: Record<string, unknown> = {}) =>
      ({ id, coach_id: COACH_ID, group_id: group, name: `שם ${id}`, status: 'active', approved: true, is_test_account: false, default_hidden_fields: [], leaderboard_opt_out: false, ...o });
    db.tables.groups.push({ id: 'g2', name: 'דבוקה 2' }, { id: 'g1', name: 'דבוקה 1' });
    db.tables.athletes.push(a('a1', 'g2'), a('b', 'g2'), a('c', 'g2'), a('d', 'g2'), a('e', 'g2'), a('hider', 'g2', { default_hidden_fields: ['pace'] }), a('other', 'g1'));
    let n = 0;
    const run = (who: string, km: number, pace: number) => ({ id: `x${++n}`, athlete_id: who, start_time: `${day()}T${String(n).padStart(2, '0')}:00:00+00:00`, activity_type: 'running', distance: km * 1000, duration: km * pace });
    for (const [who, km, pace] of [['a1', 8, 312], ['a1', 8, 312], ['b', 9, 340], ['b', 9, 340], ['c', 7, 291], ['c', 7, 291], ['d', 6, 318], ['d', 6, 318], ['e', 5, 330], ['e', 5, 330], ['hider', 50, 200], ['hider', 50, 200], ['other', 80, 250], ['other', 80, 250]] as const) {
      db.tables.athlete_activities.push(run(who, km, pace));
    }
    // b hid the pace of one run on the share sheet.
    db.tables.feed_items.push({ activity_id: 'x3', payload: { hiddenFields: ['pace'] } });
  });

  it('pack-rank, self: own pack only, hider and the other pack not counted', async () => {
    user = SELF;
    const res = await get(rank, 'pack-rank?period=month&metric=km');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ packIndex: 2, period: 'month', metric: 'km', members: 5, leader: 18, me: { rank: 2, value: 16 } });
    expect(body.rows).toBeUndefined();
  });
  it('pack-easy-pace, self: the hider, the hidden run and the other pack are not dots', async () => {
    user = SELF;
    const body = await (await get(strip, 'pack-easy-pace?period=month')).json();
    // b has one visible run left (x3 hidden): no pace. The hider and the other pack are out.
    expect(body).toMatchObject({ dots: [291, 318, 330], min: 291, max: 330, me: 312, fasterCount: 1 });
  });
  it('metric=attendance: 400 (not served yet)', async () => {
    user = SELF;
    expect((await get(rank, 'pack-rank?metric=attendance')).status).toBe(400);
  });
  it('staff: 200; another member: 403 with nothing read; signed out: 401', async () => {
    user = STAFF;
    expect((await get(rank, 'pack-rank')).status).toBe(200);
    expect((await get(strip, 'pack-easy-pace')).status).toBe(200);
    user = OTHER;
    const before = db.log.length;
    expect((await get(rank, 'pack-rank')).status).toBe(403);
    expect((await get(strip, 'pack-easy-pace')).status).toBe(403);
    expect(db.log.length).toBe(before);
    user = null;
    expect((await get(rank, 'pack-rank')).status).toBe(401);
  });
  it('under 4 counted members: 404 on the ranking, nobody else\'s number in it', async () => {
    user = SELF;
    for (const id of ['d', 'e']) db.tables.athletes.find((x) => x.id === id)!.group_id = 'g1';
    const res = await get(rank, 'pack-rank');   // a1, b, c and the hider, who is not counted
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Too few members', code: 'not_found', reason: 'too_few' });
  });
  it('an under-21 member is in nobody\'s ranking or strip, and gets neither', async () => {
    db.tables.athletes.find((x) => x.id === 'b')!.is_youth = true;
    user = SELF;
    expect(await (await get(rank, 'pack-rank')).json()).toMatchObject({ members: 4, leader: 16, me: { rank: 1 } });
    user = member('b');
    expect((await get(rank, 'pack-rank', 'b')).status).toBe(404);
    expect((await get(strip, 'pack-easy-pace', 'b')).status).toBe(404);
  });
  it('no pack: 404', async () => {
    user = SELF;
    db.tables.athletes.find((x) => x.id === 'a1')!.group_id = null;
    expect((await get(rank, 'pack-rank')).status).toBe(404);
  });
});
