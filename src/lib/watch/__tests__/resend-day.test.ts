import { describe, it, expect, vi, beforeEach } from 'vitest';

const push = vi.hoisted(() => vi.fn());
const youth = vi.hoisted(() => vi.fn());
const apple = vi.hoisted(() => ({ ids: [] as string[], deliver: vi.fn() }));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: vi.fn() }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: push }));
vi.mock('../providers/apple', () => ({
  loadAppleAthleteIds: async (_db: unknown, ids: string[]) => new Set(ids.filter((id) => apple.ids.includes(id))),
  appleProvider: { id: 'apple', isConnected: (a: { id: string }, ctx?: { appleAthleteIds?: Set<string> }) => !!ctx?.appleAthleteIds?.has(a.id), deliverWeek: apple.deliver },
}));
vi.mock('@/lib/plans/scope-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/plans/scope-server')>()),
  youthPlanReader: youth,
}));

// They chose the beep; that choice has its own tests (paceAlertsPerson).
vi.mock('@/lib/academy/pace-alerts', () => ({ paceAlertsFor: async (a: { is_academy?: boolean | null }) => !!a.is_academy }));
vi.mock('@/lib/academy/pairing-server', () => ({ loadPair: async () => ({ ok: true, pair: { isAcademy: true, academyBandId: 'band', academyPaceOffsetSec: null } }) }));

import { resendOwnDay } from '../resend-day';

// 2026-12-13 is a Sunday: the plan week's anchor. dayOfWeek 2 → Tuesday 2026-12-15.
const WEEK = '2026-12-13';
const TUESDAY = '2026-12-15';
const wo = (dayOfWeek: number, name: string) => ({
  workoutKey: `k${dayOfWeek}`, name, dayOfWeek, steps: [{ type: 'run', distance: 5000, notes: '' }],
});

interface World {
  athlete?: Record<string, unknown> | null;
  /** 'fails': every read of the club's rows answers an error. */
  club?: Record<string, unknown> | 'fails' | null;
  own?: Array<Record<string, unknown>>;
  groups?: Array<Record<string, unknown>>;
}

/** A thenable query that resolves to a fixed result whatever the filters: a list, or one row for maybeSingle. */
function q(result: unknown) {
  const list = Array.isArray(result) ? result : result == null ? [] : [result];
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'is', 'gte', 'lte', 'order', 'limit']) chain[m] = () => chain;
  chain.maybeSingle = async () => ({ data: list[0] ?? null });
  chain.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: list }).then(res);
  return chain;
}

/** The stored weeks, by what is asked: `.in('id', …)` those rows, `.is('athlete_id', null)` the club's, else the runner's own. */
function plans(w: World) {
  const club: Array<Record<string, unknown>> = w.club && w.club !== 'fails' ? [{ week_start_date: WEEK, athlete_id: null, ...w.club }] : [];
  const own = (w.own ?? []).map((row): Record<string, unknown> => ({ week_start_date: WEEK, ...row }));
  let ids: unknown[] | null = null;
  let ofClub = false;
  const answer = () => {
    if (ofClub && w.club === 'fails') return { data: null, error: { message: 'timeout' } };
    const rows: Array<Record<string, unknown>> = ids ? [...club, ...own].filter((row) => ids!.includes(row.id)) : ofClub ? club : own;
    return { data: rows, error: null };
  };
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'order', 'limit']) chain[m] = () => chain;
  chain.is = (column: string, value: unknown) => { if (column === 'athlete_id' && value === null) ofClub = true; return chain; };
  chain.in = (column: string, values: unknown[]) => { if (column === 'id') ids = values; return chain; };
  chain.maybeSingle = async () => { const { data, error } = answer(); return { data: data?.[0] ?? null, error }; };
  chain.then = (res: (v: unknown) => unknown) => Promise.resolve(answer()).then(res);
  return chain;
}

function db(w: World) {
  return {
    from: (table: string) => {
      if (table === 'athletes') return q(w.athlete ?? null);
      if (table === 'groups') return q(w.groups ?? []);
      if (table === 'weekly_plans') return plans(w);
      if (table === 'workout_deliveries') return q([]); // no session was moved
      throw new Error(`unexpected table ${table}`);
    },
  } as never;
}

const runner = { id: 'a1', name: 'Test Runner', garmin_auth: 'enc', is_academy: false, group_id: 'g1' };

beforeEach(() => {
  push.mockReset();
  youth.mockReset();
  push.mockResolvedValue({ status: 'ok' });
  apple.ids = [];
  apple.deliver.mockReset();
  apple.deliver.mockResolvedValue({ status: 'success', queued: true });
  youth.mockResolvedValue(false);
});

describe('resendOwnDay', () => {
  it('refuses a runner whose watch is not connected', async () => {
    const r = await resendOwnDay('a1', TUESDAY, db({ athlete: { ...runner, garmin_auth: null } }));
    expect(r).toEqual({ status: 'garmin-not-connected' });
    expect(push).not.toHaveBeenCalled();
  });

  it('an Apple Watch and no Garmin: that day goes to the Apple Watch (C-15)', async () => {
    apple.ids = ['a1'];
    const club = { id: 'p-club', status: 'pushed', parsed_workouts: { workouts: [wo(2, 'Tue'), wo(4, 'Thu')] } };
    const world = () => db({ athlete: { ...runner, garmin_auth: null }, club });
    expect(await resendOwnDay('a1', TUESDAY, world())).toEqual({ status: 'ok', sent: 1 });
    expect(push).not.toHaveBeenCalled();
    const [arg] = apple.deliver.mock.calls[0];
    expect(arg).toMatchObject({ planId: 'p-club', weekStartDate: WEEK, notify: false, paceTarget: false });
    expect(arg.plannedWorkouts.map((w: { name: string }) => w.name)).toEqual(['Tue']);
    apple.deliver.mockResolvedValue({ status: 'failed', error: 'x' });
    expect(await resendOwnDay('a1', TUESDAY, world())).toEqual({ status: 'failed', error: 'x' });
  });

  it('a Garmin that is connected still gets it, also with an Apple Watch', async () => {
    apple.ids = ['a1'];
    const club = { id: 'p-club', status: 'pushed', parsed_workouts: { workouts: [wo(2, 'Tue')] } };
    expect(await resendOwnDay('a1', TUESDAY, db({ athlete: runner, club }))).toEqual({ status: 'ok', sent: 1 });
    expect(push).toHaveBeenCalledTimes(1);
    expect(apple.deliver).not.toHaveBeenCalled();
  });

  it('says no-workout when there is no plan at all', async () => {
    const r = await resendOwnDay('a1', TUESDAY, db({ athlete: runner }));
    expect(r).toEqual({ status: 'no-workout' });
  });

  it('sends only the requested day of the club week', async () => {
    const club = { id: 'p-club', status: 'pushed', parsed_workouts: { workouts: [wo(2, 'Tue'), wo(4, 'Thu')] } };
    const r = await resendOwnDay('a1', TUESDAY, db({ athlete: runner, club }));
    expect(r).toEqual({ status: 'ok', sent: 1 });
    const arg = push.mock.calls[0][0];
    expect(arg.plannedWorkouts.map((w: { name: string }) => w.name)).toEqual(['Tue']);
    expect(arg.weekStartDate).toBe(WEEK);
    expect(arg.planId).toBe('p-club');
    expect(arg.paceTarget).toBe(false);
    expect(arg.notify).toBe(false);
  });

  it('says no-workout for a day the plan does not cover', async () => {
    const club = { id: 'p-club', status: 'pushed', parsed_workouts: { workouts: [wo(4, 'Thu')] } };
    const r = await resendOwnDay('a1', TUESDAY, db({ athlete: runner, club }));
    expect(r).toEqual({ status: 'no-workout' });
    expect(push).not.toHaveBeenCalled();
  });

  it('uses a Saturday date inside the Sunday-anchored week', async () => {
    const club = { id: 'p-club', status: 'pushed', parsed_workouts: { workouts: [wo(6, 'Sat')] } };
    const r = await resendOwnDay('a1', '2026-12-19', db({ athlete: runner, club }));
    expect(r).toEqual({ status: 'ok', sent: 1 });
    expect(push.mock.calls[0][0].weekStartDate).toBe(WEEK);
  });

  it("prefers an academy trainee's individual week and turns on pace alarms", async () => {
    const academy = { ...runner, is_academy: true };
    const club = { id: 'p-club', status: 'pushed', parsed_workouts: { workouts: [wo(2, 'Club')] } };
    const own = [{ id: 'p-own', status: 'pushed', athlete_id: 'a1', parsed_workouts: { workouts: [wo(2, 'Own')] } }];
    const r = await resendOwnDay('a1', TUESDAY, db({ athlete: academy, club, own }));
    expect(r).toEqual({ status: 'ok', sent: 1 });
    const arg = push.mock.calls[0][0];
    expect(arg.planId).toBe('p-own');
    expect(arg.paceTarget).toBe(true);
    expect(arg.plannedWorkouts[0].name).toBe('Own');
  });

  it('never turns on pace alarms for the club week, even for an academy member', async () => {
    const academy = { ...runner, is_academy: true };
    const club = { id: 'p-club', status: 'pushed', parsed_workouts: { workouts: [wo(2, 'Club')] } };
    await resendOwnDay('a1', TUESDAY, db({ athlete: academy, club }));
    expect(push.mock.calls[0][0].paceTarget).toBe(false);
  });

  it('ignores plan rows that are not this athlete\'s', async () => {
    const academy = { ...runner, is_academy: true };
    const own = [{ id: 'p-other', status: 'pushed', athlete_id: 'someone-else', parsed_workouts: { workouts: [wo(2, 'Other')] } }];
    const r = await resendOwnDay('a1', TUESDAY, db({ athlete: academy, own }));
    expect(r).toEqual({ status: 'no-workout' });
  });

  it('a hand-written week beats the club week', async () => {
    const club = { id: 'p-club', status: 'pushed', parsed_workouts: { workouts: [wo(2, 'Club')] } };
    const own = [{ id: 'p-manual', athlete_id: 'a1', parsed_workouts: { manual: true, workouts: [wo(2, 'Mine')] } }];
    await resendOwnDay('a1', TUESDAY, db({ athlete: runner, club, own }));
    const arg = push.mock.calls[0][0];
    expect(arg.planId).toBe('p-manual');
    expect(arg.plannedWorkouts[0].name).toBe('Mine');
    expect(arg.paceTarget).toBe(false);
  });

  it('a hand-written week whose club week could not be read: not read, and nothing is pushed', async () => {
    const own = [{ id: 'p-manual', athlete_id: 'a1', parsed_workouts: { manual: true, workouts: [wo(2, 'Mine')] } }];
    expect(await resendOwnDay('a1', TUESDAY, db({ athlete: runner, club: 'fails', own }))).toEqual({ status: 'failed', error: 'plan-not-read' });
    expect(push).not.toHaveBeenCalled();
  });

  it('not known whether they are a youth: nothing of the club\'s is sent, and an academy week still goes', async () => {
    youth.mockResolvedValue(null);
    const club = { id: 'p-club', status: 'pushed', parsed_workouts: { workouts: [wo(2, 'Club')] } };
    expect(await resendOwnDay('a1', TUESDAY, db({ athlete: runner, club }))).toEqual({ status: 'failed', error: 'plan-not-read' });
    expect(push).not.toHaveBeenCalled();
    const own = [{ id: 'p-own', status: 'pushed', athlete_id: 'a1', parsed_workouts: { workouts: [wo(2, 'Own')] } }];
    expect(await resendOwnDay('a1', TUESDAY, db({ athlete: { ...runner, is_academy: true }, club, own }))).toEqual({ status: 'ok', sent: 1 });
    expect(push.mock.calls[0][0].planId).toBe('p-own');
  });

  it('an academy-only trainee never gets the club week', async () => {
    const academyOnly = { ...runner, is_academy: true, group_id: null };
    const club = { id: 'p-club', status: 'pushed', parsed_workouts: { workouts: [wo(2, 'Club')] } };
    const r = await resendOwnDay('a1', TUESDAY, db({ athlete: academyOnly, club }));
    expect(r).toEqual({ status: 'no-workout' });
  });

  it('a youth never gets the club week', async () => {
    youth.mockResolvedValue(true);
    const club = { id: 'p-club', status: 'pushed', parsed_workouts: { workouts: [wo(2, 'Club')] } };
    const r = await resendOwnDay('a1', TUESDAY, db({ athlete: runner, club }));
    expect(r).toEqual({ status: 'no-workout' });
  });

  it('passes the push failure back with its error, or a default', async () => {
    const club = { id: 'p-club', status: 'pushed', parsed_workouts: { workouts: [wo(2, 'Tue')] } };
    push.mockResolvedValueOnce({ status: 'failed', error: 'garmin down' });
    expect(await resendOwnDay('a1', TUESDAY, db({ athlete: runner, club }))).toEqual({ status: 'failed', error: 'garmin down' });
    push.mockResolvedValueOnce({ status: 'failed' });
    expect(await resendOwnDay('a1', TUESDAY, db({ athlete: runner, club }))).toEqual({ status: 'failed', error: 'push-failed' });
  });
});
