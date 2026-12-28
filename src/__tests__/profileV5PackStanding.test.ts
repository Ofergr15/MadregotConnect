import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { onePerRun, packRank, packWindow, packWindowLabels, withoutPrivateRuns, type PackMember, type PackRun } from '@/lib/profile/pack-standing';
import { FEATURES } from '@/lib/features/flags';
import { COACH_ID } from '@/lib/constants';
import { addDaysToDateStr, israelToday } from '@/lib/utils';

/**
 * Profile v5, דבוקה (CLAUDE.md "Recorded exposure change, 2026-12-24"): behind `pack_standing`
 * (default off), own pack only, the member's own place plus counts, nobody named,
 * and anyone hiding pace and every teammate's "רק אני" run out of it.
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


let flag: { on: boolean; failed: boolean } = { on: true, failed: false };
vi.mock('@/lib/features/server', () => ({
  readEnablementRows: async () => ({ rows: flag.on ? [{ feature: 'pack_standing', scope_type: 'club', scope_id: '*', enabled: true }] : [], failed: flag.failed }),
}));

let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const { PACK_CACHE_MS, clearPackCache } = await import('@/lib/profile/pack-standing-server');
const rank = await import('@/app/api/athletes/[id]/pack-rank/route');
const get = (mod: typeof rank, path: string, id = 'a1') =>
  mod.GET(new Request(`http://x/api/athletes/${id}/${path}`, { headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id }) });

const today = '2026-12-16';
const W = packWindow(today, 'month');
const m = (id: string, o: Partial<PackMember> = {}): PackMember => ({ id, defaultHiddenFields: [], ...o });
let seq = 0;
// `pace` sec/km over `km` km on `day`.
const r = (athleteId: string, km: number, day = '2026-12-10', pace = 300, o: Partial<PackRun> = {}): PackRun =>
  ({ id: `r${++seq}`, athleteId, startTime: `${day}T0${seq % 9}:00:00+00:00`, activityType: 'running', distance: km * 1000, duration: km * pace, ...o });

describe('packWindow', () => {
  it('month = 4 Monday weeks ending this week, and the same span before', () => {
    expect(W).toMatchObject({ from: '2026-11-23', to: today, previousFrom: '2026-10-26', previousTo: '2026-11-22', weeks: 4 });
    expect(packWindowLabels(W)).toEqual({ rangeLabel: '23.11-16.12', weekTicks: ['23.11', '14.12'] });
  });
  it('from Sunday: the same periods on Sunday weeks, on the first and the last day of a week and over the new year', () => {
    const sunday = packWindow(today, 'month', 0);
    expect(sunday).toMatchObject({ from: '2026-11-22', to: today, previousFrom: '2026-10-25', previousTo: '2026-11-21', weeks: 4 });
    expect(packWindowLabels(sunday)).toEqual({ rangeLabel: '22.11-16.12', weekTicks: ['22.11', '13.12'] });
    expect(packWindow('2027-01-02', 'week', 0)).toMatchObject({ from: '2026-12-27', previousFrom: '2026-12-20', previousTo: '2026-12-26' });
    expect(packWindow('2027-01-03', 'week', 0)).toMatchObject({ from: '2027-01-03', previousFrom: '2026-12-27', previousTo: '2027-01-02' });
    expect(packWindow('2027-01-03', 'week')).toMatchObject({ from: '2026-12-28', previousFrom: '2026-12-21', previousTo: '2026-12-27' });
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
  it('runs metric counts runs; a Strava twin counts once', () => {
    const twin = r('a1', 10, '2026-12-11');
    const out = packRank({ viewerId: 'a1', members: [m('a1')], runs: [twin, { ...twin, id: 'twin' }, r('a1', 5, '2026-12-12')], metric: 'runs', window: W });
    expect(out.me.value).toBe(2);
    expect(out.me.toNext).toBeNull();
    expect(out.me.toBelow).toBeNull();
  });
  it('never a pace, a row list or any name', () => {
    const out = packRank({ viewerId: 'a1', members, runs, metric: 'km', window: W });
    expect(JSON.stringify(out)).not.toMatch(/pace|rows|name/i);
  });
});

describe('two stored copies of one run', () => {
  const copy = (o: Partial<PackRun> = {}) => r('b', 10, '2026-12-10', 300, { startTime: '2026-12-10T05:00:00+00:00', ...o });
  it('count once, as the longer one', () => {
    expect(onePerRun([copy(), copy({ distance: 10100 })])).toMatchObject([{ distance: 10100 }]);
    expect(onePerRun([copy(), copy({ distance: 9900 })])).toMatchObject([{ distance: 10000 }]);
  });
  it('a private mark on one copy takes both out; the viewer keeps their own', () => {
    const marked = copy(); const twin = copy(); const other = r('b', 5, '2026-12-11');
    const mine = r('a1', 5, '2026-12-11');
    const out = withoutPrivateRuns([marked, twin, other, mine], new Set([marked.id, mine.id]), 'a1');
    expect(out.map((x) => x.id)).toEqual([other.id, mine.id]);
  });
});

describe('the routes', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const day = () => addDaysToDateStr(israelToday(), -1);
  beforeEach(() => {
    user = null;
    clearPackCache();
    flag = { on: true, failed: false };
    db = createMemoryDb({
      schema: {
        athletes: ['id', 'coach_id', 'group_id', 'name', 'status', 'approved', 'is_test_account', 'default_hidden_fields', 'leaderboard_opt_out'],
        groups: ['id', 'name'],
        athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type', 'distance', 'duration'],
        feed_items: ['id', 'activity_id', 'author_athlete_id', 'visibility', 'payload'],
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
    db.tables.feed_items.push({ id: 'f3', activity_id: 'x3', author_athlete_id: 'b', visibility: 'club', payload: { hiddenFields: ['pace'] } });
  });

  it('pack-rank, self: own pack only, hider and the other pack not counted', async () => {
    user = SELF;
    const res = await get(rank, 'pack-rank?period=month&metric=km');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ packIndex: 2, period: 'month', metric: 'km', members: 5, leader: 18, me: { rank: 2, value: 16 } });
    expect(body.rows).toBeUndefined();
  });
  it('metric=attendance: 400 (not served yet)', async () => {
    user = SELF;
    expect((await get(rank, 'pack-rank?metric=attendance')).status).toBe(400);
  });
  it('staff: 200; another member: 403 with nothing read; signed out: 401', async () => {
    user = STAFF;
    expect((await get(rank, 'pack-rank')).status).toBe(200);
    user = OTHER;
    const before = db.log.length;
    expect((await get(rank, 'pack-rank')).status).toBe(403);
    expect(db.log.length).toBe(before);
    user = null;
    expect((await get(rank, 'pack-rank')).status).toBe(401);
  });
  it('no pack: 404', async () => {
    user = SELF;
    db.tables.athletes.find((x) => x.id === 'a1')!.group_id = null;
    expect((await get(rank, 'pack-rank')).status).toBe(404);
  });

  const onlyMe = (activity: string, who: string) =>
    db.tables.feed_items.push({ id: `p-${activity}`, activity_id: activity, author_athlete_id: who, visibility: 'private', payload: {} });
  const ask = () => get(rank, 'pack-rank?period=month');

  it('SWITCH: default off; off or unreadable = 404 JSON with no pack read, for staff too', async () => {
    expect(FEATURES.pack_standing.defaultEnabled).toBe(false);
    for (const f of [{ on: false, failed: false }, { on: true, failed: true }]) {
      flag = f;
      for (const who of [SELF, STAFF]) {
        user = who;
        const before = db.log.length;
        const res = await ask();
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: 'Not found', code: 'not_found' });
        expect(db.log.slice(before).join(' ')).not.toMatch(/athlete_activities|feed_items/);
      }
    }
  });
  it('NOBODY NAMED: no name in the answer', async () => {
    user = SELF;
    const res = await ask();
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).not.toMatch(/שם|name/i);
    expect(text).not.toMatch(/"(b|c|d|e|hider)"/);
  });
  it('ONLY ME: a teammate\'s private run is not in it; the member\'s own still counts', async () => {
    user = SELF;
    onlyMe('x4', 'b');
    onlyMe('x1', 'a1');
    onlyMe('x5', 'c');
    // b keeps 9 of 18 km; c 7 of 14; a1 keeps both of theirs and leads.
    expect(await (await ask()).json()).toMatchObject({ members: 5, leader: 16, me: { rank: 1, value: 16 } });
  });
  /** Every read of `table` (or only those that ask for `column`) fails from here on. */
  const failing = (table: string, column = '') => {
    const real = db.client.from.bind(db.client);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(db.client, 'from').mockImplementation(((name: string) => {
      const q = real(name) as unknown as { select: (c?: string) => unknown };
      if (name !== table) return q;
      const select = q.select.bind(q);
      q.select = (c?: string) => {
        if (!(c ?? '').includes(column)) return select(c);
        const bad: unknown = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => void) => ok({ data: null, error: { code: '57014', message: 'timeout' } }) : () => bad) });
        return bad;
      };
      return q;
    }) as never);
  };
  const noNumbers = async (res: Response) => {
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/\d/);
  };

  it('ONLY ME unreadable: no numbers', async () => {
    user = SELF;
    failing('feed_items');
    await noNumbers(await ask());
  });

  it('OFF THE BOARDS: a teammate who opted out is in no count, value or gap', async () => {
    user = SELF;
    db.tables.athletes.find((x) => x.id === 'b')!.leaderboard_opt_out = true;
    // b led with 18 km: the leader is now a1 themself, with nobody above.
    expect(await (await ask()).json()).toMatchObject({ members: 4, leader: 16, me: { rank: 1, value: 16, toNext: null } });
    db.tables.athletes.find((x) => x.id === 'c')!.leaderboard_opt_out = true;
    expect((await ask()).status).toBe(404);
  });
  it('OFF THE BOARDS: the one who opted out still sees their own place', async () => {
    user = SELF;
    db.tables.athletes.find((x) => x.id === 'a1')!.leaderboard_opt_out = true;
    expect(await (await get(rank, 'pack-rank')).json()).toMatchObject({ members: 5, me: { rank: 2, value: 16 } });
  });
  it('OFF THE BOARDS unreadable: no numbers', async () => {
    user = SELF;
    failing('athletes', 'leaderboard_opt_out');
    await noNumbers(await ask());
  });

  it('CACHE: run rows are read once a minute per pack; opting out, hiding and "only me" count at once', async () => {
    user = SELF;
    const reads = (table: string) => db.log.filter((l) => l.table === table).length;
    await Promise.all([get(rank, 'pack-rank'), get(rank, 'pack-rank')]);
    expect(reads('athlete_activities')).toBe(1);
    onlyMe('x3', 'b');
    expect(await (await get(rank, 'pack-rank')).json()).toMatchObject({ leader: 16 });
    expect(reads('athlete_activities')).toBe(1);
    const at = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at + PACK_CACHE_MS + 1000);
    await get(rank, 'pack-rank');
    expect(reads('athlete_activities')).toBe(2);
    clock.mockRestore();
  });
  describe('week=plan, on Sunday 3.1.2027', () => {
    /** Saturday 2.1: b leads with 30 km, a1 has 10. Sunday 3.1: a1 has 12 and b has 5. */
    beforeEach(() => {
      user = SELF;
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-03T08:00:00Z') });
      let n = 0;
      const run = (who: string, day: string, km: number) =>
        ({ id: `s${++n}`, athlete_id: who, start_time: `${day}T0${n}:00:00+00:00`, activity_type: 'running', distance: km * 1000, duration: km * 300 });
      db.tables.athlete_activities.splice(0, Infinity, run('a1', '2027-01-02', 10), run('b', '2027-01-02', 30), run('a1', '2027-01-03', 12), run('b', '2027-01-03', 5));
    });
    afterEach(() => { vi.useRealTimers(); });
    const monday = { rangeLabel: '28.12-3.01', leader: 35, me: { rank: 2, value: 22, previousRank: null } };
    const sunday = { rangeLabel: '3.01-3.01', leader: 12, me: { rank: 1, value: 12, previousRank: 2 }, weekStartsOn: 'sunday' };
    const week = async (more = '') => (await get(rank, `pack-rank?period=week${more}`)).json();

    it('the new week has begun, and the answer says it is a Sunday week', async () => {
      expect(await week('&week=plan')).toMatchObject(sunday);
    });
    it('AN OLDER APP: without it the whole answer is what it was', async () => {
      const was = {
        athleteId: 'a1', packIndex: 2, period: 'week', metric: 'km', rangeLabel: '28.12-3.01', weekTicks: ['28.12'], members: 5,
        me: { rank: 2, value: 22, previousRank: null, toNext: 13, toBelow: 22 }, leader: 35, median: 0,
      };
      expect(await week()).toEqual(was);
      expect(await week('&week=2027-01-03')).toEqual(was);
    });
    it.each([['Monday', true], ['Sunday', false]])('CACHE: the two weeks never mix, %s asked first', async (_first, mondayFirst) => {
      for (const isMonday of [mondayFirst, !mondayFirst, mondayFirst]) {
        expect(await week(isMonday ? '' : '&week=plan')).toMatchObject(isMonday ? monday : sunday);
      }
      expect(db.log.filter((l) => l.table === 'athlete_activities')).toHaveLength(2);
    });
  });
  it('under 4 counted members: 404', async () => {
    user = SELF;
    for (const id of ['d', 'e']) db.tables.athletes.find((x) => x.id === id)!.group_id = 'g1';
    const res = await ask();
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ reason: 'too_few' });
  });
});
