import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildBoard, columnOf, monthRange, placeOf, podiumOf, weekRange, type BoardMember, type BoardRun } from '@/lib/club/numbers-board';

/** GET /api/club/numbers: packs 1 to 3 against the academy's tracks, the days, and the viewer's own nameless place. */
const state = { rows: {} as Record<string, unknown[]>, closed: false, optedOut: new Set<string>(), hidden: new Set<string>(), once: false, me: 'b' as string | null, fail: false };
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const b: any = {};
      for (const m of ['select', 'eq', 'or', 'in', 'gte', 'lt', 'order', 'range', 'returns']) b[m] = () => b;
      b.then = (ok: (v: unknown) => unknown) => Promise.resolve(state.fail ? { data: null, error: { message: 'down' } } : { data: state.rows[table] ?? [], error: null }).then(ok);
      return b;
    },
  }),
}));
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: () => {} }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: state.me } }) }));
vi.mock('@/lib/athletes/test-caller-scope', () => ({ isTestCaller: async () => state.closed }));
vi.mock('@/lib/athletes/test-accounts', async (orig) => ({ ...(await orig<object>()), testAccountIds: async () => new Set() }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), clubHiddenIds: async () => state.hidden }));
vi.mock('@/lib/auth/pending-athletes', () => ({ pendingAthleteIds: async () => new Set<string>() }));
vi.mock('@/lib/records/opt-out', async (orig) => ({ ...(await orig<object>()), leaderboardOptOutIds: async () => state.optedOut }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (k: string) => k === 'club_runs_once' && state.once }));

const TODAY = '2027-01-14';
const member = (id: string, column: BoardMember['column'], optedOut = false): BoardMember => ({ id, column, optedOut });
const ran = (athleteId: string, day: string, km: number): BoardRun => ({ athleteId, day, meters: km * 1000 });

describe('the period', () => {
  it('a week is seven days from Monday, or from Sunday, against the same days a week before', () => {
    expect(weekRange(TODAY, 1)).toMatchObject({ from: '2027-01-11', to: '2027-01-17', before: { from: '2027-01-04', to: '2027-01-07' } });
    expect(weekRange(TODAY, 0)).toMatchObject({ from: '2027-01-10', to: '2027-01-16', before: { from: '2027-01-03', to: '2027-01-07' } });
  });
  it('this month is compared up to the same day, across the year', () => {
    expect(monthRange(TODAY)).toEqual({ period: 'month', from: '2027-01-01', to: '2027-01-31', before: { from: '2026-12-01', to: '2026-12-14' }, older: '2026-12', newer: null });
    expect(monthRange('2027-03-31')!.before).toEqual({ from: '2027-02-01', to: '2027-02-28' });
  });
  it('a month that is over has no comparison, and the last one back has no older', () => {
    expect(monthRange(TODAY, '2026-12')).toMatchObject({ to: '2026-12-31', before: null, older: '2026-11', newer: '2027-01' });
    expect(monthRange(TODAY, '2026-01')).toMatchObject({ older: null, newer: '2026-02' });
  });
  it('refuses the future, too far back, and what is not a month', () => {
    for (const m of ['2027-02', '2025-12', '2026-13', 'x', '2026-1']) expect(monthRange(TODAY, m), m).toBeNull();
  });
});

describe('the board', () => {
  it('an academy member counts in the academy only, also with a pack', () => {
    expect(columnOf({ academy: true, online: false, packIndex: 0 })).toBe('teams');
    expect(columnOf({ academy: true, online: true, packIndex: 1 })).toBe('online');
    expect(columnOf({ academy: false, online: false, packIndex: 2 })).toBe('pack3');
    expect(columnOf({ academy: false, online: false, packIndex: -1 })).toBeNull();
  });
  it('what stands beside each other adds up, with runners who have no pack', () => {
    const { board } = buildBoard(monthRange(TODAY)!, [member('a', 'pack1'), member('b', 'pack2'), member('c', 'teams'), member('d', 'online'), member('e', null)], [
      ran('a', '2027-01-02', 10.5), ran('b', '2027-01-02', 10.5), ran('c', '2027-01-03', 8.4), ran('d', '2027-01-03', 20.4), ran('e', '2027-01-04', 3),
      ran('a', '2026-12-14', 60), ran('a', '2026-12-15', 99), ran('stranger', '2027-01-02', 50),
    ]);
    expect(board.groups.map((g) => [g.key, g.members, g.km])).toEqual([['club', 2, 22], ['academy', 2, 28]]);
    expect(board).toMatchObject({ totalKm: 53, unplacedKm: 3, compareKm: -7, busiestDay: '2027-01-03' });
    expect(board.totalKm).toBe(board.groups.reduce((s, g) => s + g.km, 0) + board.unplacedKm);
    expect(board.days).toHaveLength(31);
    expect(board.days[2]).toEqual({ date: '2027-01-03', km: 28, club: 0, academy: 28, columns: { pack1: 0, pack2: 0, pack3: 0, teams: 8, online: 20 } });
  });
  it('an empty period has no busy day and nothing to compare with', () => {
    expect(buildBoard(weekRange(TODAY, 1), [member('a', 'pack1')], []).board).toMatchObject({ totalKm: 0, compareKm: null, busiestDay: null });
  });
});

describe('my place', () => {
  const base = buildBoard(weekRange(TODAY, 1), [member('a', 'pack2'), member('b', 'pack2'), member('c', 'pack2'), member('d', 'pack2'), member('out', 'pack2', true), member('x', 'pack1'), member('n', null)], [
    ran('a', '2027-01-11', 30), ran('b', '2027-01-11', 21.3), ran('c', '2027-01-12', 21.3), ran('out', '2027-01-12', 25), ran('x', '2027-01-12', 90),
  ]);
  it('equal km share a place, and the gap is to the nearest one above', () => {
    expect(placeOf(base, 'b')).toEqual({
      group: 'club', column: 'pack2', km: 21.3, rank: 2, of: 4, gapKm: 8.7,
      bars: [{ km: 30, mine: false }, { km: 21.3, mine: true }, { km: 21.3, mine: false }, { km: 0, mine: false }],
    });
    expect(placeOf(base, 'a')).toMatchObject({ rank: 1, gapKm: null });
  });
  it('no place before the first run, and none without a pack', () => {
    expect(placeOf(base, 'd')).toMatchObject({ km: 0, rank: null, gapKm: null, of: 4 });
    expect(placeOf(base, 'n')).toBeNull();
    expect(placeOf(base, null)).toBeNull();
  });
  it('whoever left the boards is seen by nobody but themself', () => {
    expect(placeOf(base, 'b')!.bars.some((b) => b.km === 25)).toBe(false);
    expect(placeOf(base, 'out')).toMatchObject({ rank: 2, of: 5, gapKm: 5 });
  });
});

describe('the podium', () => {
  const named = (id: string, over: Partial<BoardMember> = {}): BoardMember => ({ id, column: 'pack1', optedOut: false, name: `Runner ${id}`, avatarUrl: null, ...over });
  const runs = [ran('a', '2027-01-11', 30), ran('b', '2027-01-11', 41), ran('c', '2027-01-12', 30), ran('d', '2027-01-12', 12), ran('out', '2027-01-12', 90), ran('blank', '2027-01-12', 80)];
  const base = buildBoard(weekRange(TODAY, 1), [named('a'), named('b', { column: 'teams' }), named('c'), named('d'), named('e'), named('out', { optedOut: true }), named('blank', { name: ' ' })], runs);
  it('three with the most km, equal km share a place', () => {
    expect(podiumOf(base, 'c').map((p) => [p.id, p.km, p.rank, p.mine])).toEqual([['b', 41, 1, false], ['a', 30, 2, false], ['c', 30, 2, true]]);
  });
  it('whoever left the boards is not there, for themself either', () => {
    expect(podiumOf(base, 'out').some((p) => p.id === 'out')).toBe(false);
  });
  it('nobody stands on it before the first run', () => {
    expect(podiumOf(buildBoard(weekRange(TODAY, 1), [named('a')], []), 'a')).toEqual([]);
  });
});

describe('GET /api/club/numbers', () => {
  const israelToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
  const get = async (q = '') => {
    const { GET } = await import('@/app/api/club/numbers/route');
    const res = await GET(new Request(`http://x/api/club/numbers${q}`));
    return { status: res.status, body: await res.json() };
  };
  const row = (id: string, athlete_id: string, m: number, over = {}) => ({ id, athlete_id, activity_type: 'running', distance: m, duration: m / 3, start_time: `${israelToday()}T07:00:00+00:00`, source: 'garmin', ...over });
  beforeEach(() => {
    Object.assign(state, { closed: false, optedOut: new Set(), hidden: new Set(['youth']), once: false, me: 'b', fail: false });
    state.rows = {
      athletes: [
        { id: 'a', name: 'Runner A', avatar_url: 'https://x/a.jpg', is_academy: false, academy_track: null, groups: { name: 'Group 1' } },
        { id: 'b', name: 'Runner B', is_academy: true, academy_track: null, groups: { name: 'Group 1' } },
        { id: 'c', name: 'Runner C', is_academy: true, academy_track: 'online', groups: null },
        { id: 'youth', name: 'Youth', is_academy: true, academy_track: null, groups: null },
      ],
      athlete_activities: [
        row('1', 'a', 10000), row('2', 'b', 8000), row('3', 'b', 8010, { source: 'strava' }), row('4', 'c', 6000), row('5', 'youth', 50000),
        row('6', 'a', 40000, { activity_type: 'cycling' }),
      ],
    };
  });

  it('splits by pack and track, leaves out youth and rides, and names only the podium', async () => {
    const { status, body } = await get('?period=month');
    expect(status).toBe(200);
    expect(body.groups.map((g: { columns: Array<{ km: number }> }) => g.columns.map((c) => c.km))).toEqual([[10, 0, 0], [16, 6]]);
    expect(body.mine).toMatchObject({ group: 'academy', column: 'teams', rank: 1, of: 1 });
    expect(body.podium.map((p: { name: string; km: number }) => [p.name, p.km])).toEqual([['Runner B', 16], ['Runner A', 10], ['Runner C', 6]]);
    expect(body.podium[1]).toMatchObject({ avatarUrl: 'https://x/a.jpg', column: 'pack1', mine: false });
    expect(JSON.stringify({ ...body, podium: null })).not.toMatch(/athlete|"id"|name/);
  });
  it('one run from both watches counts once where the club counts so', async () => {
    state.once = true;
    expect((await get()).body.groups[1].columns[0].km).toBe(8);
  });
  it('a closed caller gets an empty club', async () => {
    state.closed = true;
    expect((await get()).body).toMatchObject({ totalKm: 0, mine: null, podium: [] });
  });
  it('says Sunday only when asked for it', async () => {
    expect((await get()).body).not.toHaveProperty('weekStartsOn');
    const { body } = await get('?week=plan');
    expect(body.weekStartsOn).toBe('sunday');
    expect(new Date(`${body.from}T12:00:00Z`).getUTCDay()).toBe(0);
  });
  it('400 for a period that does not exist, 500 and no numbers for a failed read', async () => {
    expect((await get('?period=year')).status).toBe(400);
    expect((await get('?period=month&month=2999-01')).status).toBe(400);
    state.fail = true;
    const failed = await get();
    expect(failed.status).toBe(500);
    expect(failed.body).not.toHaveProperty('totalKm');
  });
});
