import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { SHARE_ERRORS, type ShareErrorCode, type ShareRow } from '@/lib/workout-shares/model';

/**
 * lib/workout-shares/server.ts, unit by unit: the error envelope, every refusal of the gate, the workout
 * summaries (plan day by the sender's lane, activity only when it is the sender's own, best effort on a
 * failed read), and the early refusals of the list and respond handlers. The end-to-end route behaviour is
 * in workoutShares.test.ts.
 */

const ME = uid(), MATE = uid(), OTHER = uid();
const G1 = uid();
const ACT = uid(), OTHERS_ACT = uid();

type CallerShape = { athleteId: string | null; isStaff: boolean; isSuperUser: boolean; viewingAsBy?: string };
const caller: { current: CallerShape } = { current: { athleteId: ME, isStaff: false, isSuperUser: false } };
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async (r: Request) => (r.headers.get('authorization')
    ? { denied: null, caller: { email: 'x', canApprove: false, role: 'runner', ...caller.current } }
    : { denied: new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }), caller: {} }),
}));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const flags: Record<string, boolean> = { native_workout_share: true, notif_workout_share: false };
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (key: string) => !!flags[key] }));
const lane = { current: (_id: string, _date: string) => 2 };
const laneCalls: string[][] = [];
const packsDown = { current: false };
vi.mock('@/lib/groups/pack-history', () => ({
  noClubWeek: () => false, readPackHistory: async () => [],
  loadPackLanes: async (_db: unknown, ids: string[]) => { laneCalls.push(ids); if (packsDown.current) throw new Error('down'); return (id: string, date: string) => lane.current(id, date); },
}));
const swallowed: string[] = [];
vi.mock('@/lib/errors/swallowed', () => ({ noteSwallowed: (where: string) => { swallowed.push(where); } }));

const { shareError, shareGate, loadSummaries, listShares, respondToShare } = await import('@/lib/workout-shares/server');

function freshDb() {
  db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'group_id', 'status', 'coach_id', 'avatar_url'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status'],
      weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source'],
      athlete_activities: ['id', 'athlete_id', 'name', 'distance'],
      workout_shares: ['id', 'from_athlete', 'to_athlete', 'group_id', 'plan_week_start', 'plan_day', 'activity_id', 'message', 'status', 'created_at', 'updated_at'],
    },
  });
  db.tables.athletes.push(
    { id: ME, name: 'Dana', group_id: G1, status: 'active', coach_id: COACH_ID, avatar_url: null },
    { id: MATE, name: 'Noa', group_id: G1, status: 'active', coach_id: COACH_ID, avatar_url: null },
  );
}

const authed = (url = 'http://x/api/workout-shares', init: RequestInit = {}) =>
  new Request(url, { ...init, headers: { authorization: 'Bearer t', ...(init.headers || {}) } });

const share = (over: Partial<ShareRow> = {}): ShareRow => ({
  id: uid(), from_athlete: MATE, to_athlete: ME, group_id: null, plan_week_start: null, plan_day: null,
  activity_id: null, message: null, status: 'sent', created_at: '2026-12-01T10:00:00.000Z', ...over,
} as ShareRow);

const step = (meters: number) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: meters, targetType: 'no_target' });

beforeEach(() => {
  freshDb();
  caller.current = { athleteId: ME, isStaff: false, isSuperUser: false };
  flags.native_workout_share = true;
  flags.notif_workout_share = false;
  lane.current = () => 2;
  laneCalls.length = 0;
  packsDown.current = false;
  swallowed.length = 0;
});

describe('the packs could not be read', () => {
  it('a plan day has no summary, never another pack\'s; a shared run keeps its own', async () => {
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, status: 'pushed', week_start_date: '2026-11-29', parsed_workouts: { workouts: [{ dayOfWeek: 1, name: 'Tempo', steps: [step(8000)] }] } });
    db.tables.athlete_activities.push({ id: ACT, athlete_id: MATE, name: 'Morning run', distance: 10000 });
    const day = share({ plan_week_start: '2026-11-29', plan_day: 1 }), ran = share({ activity_id: ACT });
    expect((await loadSummaries(db.client as never, [day, ran])).get(day.id)).not.toBeNull();
    packsDown.current = true;
    const out = await loadSummaries(db.client as never, [day, ran]);
    expect(out.get(day.id)).toBeNull();
    expect(out.get(ran.id)).not.toBeNull();
  });
});

describe('shareError', () => {
  it('maps every code to its status and echoes the code', async () => {
    for (const code of Object.keys(SHARE_ERRORS) as ShareErrorCode[]) {
      const res = shareError(code);
      expect(res.status).toBe(SHARE_ERRORS[code]);
      expect(await res.json()).toEqual({ error: code, code });
    }
  });
  it('uses the message when given, keeps the code', async () => {
    const res = shareError('feature_off', 'not found');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not found', code: 'feature_off' });
  });
});

describe('shareGate', () => {
  const deniedCode = async (g: Awaited<ReturnType<typeof shareGate>>) => {
    expect(g.denied).not.toBeNull();
    const res = g.denied as Response;
    return { status: res.status, body: await res.json() };
  };

  it('passes an active club member and names them from the row, not the request', async () => {
    const g = await shareGate(authed());
    expect(g.denied).toBeNull();
    if (g.denied) return;
    expect(g.me).toEqual({ id: ME, name: 'Dana', group_id: G1, isStaff: false });
    expect(g.db).toBe(db.client);
  });
  it('carries the staff bit from the verified caller', async () => {
    caller.current = { athleteId: ME, isStaff: true, isSuperUser: false };
    const g = await shareGate(authed());
    expect(!g.denied && g.me.isStaff).toBe(true);
  });
  it('passes the session refusal through untouched', async () => {
    const g = await shareGate(new Request('http://x/api/workout-shares'));
    expect((g.denied as Response).status).toBe(401);
  });
  it('a session with no athlete is not a member', async () => {
    caller.current = { athleteId: null, isStaff: true, isSuperUser: true };
    expect(await deniedCode(await shareGate(authed()))).toEqual({ status: 403, body: { error: 'not_member', code: 'not_member' } });
  });
  it('flag off answers 404 feature_off, before any athlete read', async () => {
    flags.native_workout_share = false;
    expect(await deniedCode(await shareGate(authed()))).toEqual({ status: 404, body: { error: 'not found', code: 'feature_off' } });
    expect(db.log.some((l) => l.table === 'athletes')).toBe(false);
  });
  it('never while viewing as someone else', async () => {
    caller.current = { athleteId: ME, isStaff: true, isSuperUser: false, viewingAsBy: OTHER };
    const r = await deniedCode(await shareGate(authed()));
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('not_member');
  });
  it('refuses a missing row, an inactive athlete and another club', async () => {
    caller.current = { athleteId: OTHER, isStaff: false, isSuperUser: false };
    expect((await deniedCode(await shareGate(authed()))).status).toBe(403);

    db.tables.athletes[0].status = 'paused';
    caller.current = { athleteId: ME, isStaff: false, isSuperUser: false };
    expect((await deniedCode(await shareGate(authed()))).status).toBe(403);

    db.tables.athletes[0].status = 'active';
    db.tables.athletes[0].coach_id = uid();
    expect((await deniedCode(await shareGate(authed()))).status).toBe(403);
  });
});

describe('loadSummaries', () => {
  const WEEK = '2026-11-29';
  const plan = (workouts: unknown[]) => ({ id: uid(), coach_id: COACH_ID, athlete_id: null, status: 'pushed', week_start_date: WEEK, parsed_workouts: { workouts } });

  it('no rows: no reads at all', async () => {
    const out = await loadSummaries(db.client, []);
    expect(out.size).toBe(0);
    expect(db.log).toHaveLength(0);
    expect(laneCalls).toHaveLength(0);
  });

  it('a plan day: the club week, the day with steps, titled and in km', async () => {
    db.tables.weekly_plans.push(plan([
      { dayOfWeek: 3, name: 'empty day', steps: [] },
      { dayOfWeek: 3, name: 'Tempo', workoutName: '3 × 2 ק״מ', steps: [step(8000)] },
    ]));
    const r = share({ plan_week_start: `${WEEK}T00:00:00Z`, plan_day: 3 });
    const out = await loadSummaries(db.client, [r]);
    expect(out.get(r.id)).toEqual({ title: '3 × 2 ק״מ', sub: '8 ק״מ' });
    // The sender's lane is asked for, on the plan day's date.
    expect(laneCalls).toEqual([[MATE]]);
  });

  it('reads the lane on the plan day date and picks that group of a grouped week', async () => {
    const seen: string[] = [];
    lane.current = (_id, date) => { seen.push(date); return 3; };
    db.tables.weekly_plans.push({
      id: uid(), coach_id: COACH_ID, athlete_id: null, status: 'pushed', week_start_date: WEEK,
      parsed_workouts: {
        group1: { workouts: [{ dayOfWeek: 2, name: 'G1 run', steps: [step(10000)] }] },
        group2: { workouts: [{ dayOfWeek: 2, name: 'G2 run', steps: [step(8000)] }] },
        group3: { workouts: [{ dayOfWeek: 2, name: 'G3 run', steps: [step(6500)] }] },
      },
    });
    const r = share({ plan_week_start: WEEK, plan_day: 2 });
    const out = await loadSummaries(db.client, [r]);
    expect(seen).toEqual(['2026-12-01']);
    expect(out.get(r.id)).toEqual({ title: 'G3 run', sub: '6.5 ק״מ' });
  });

  it('a personal week (athlete_id set) and another coach are not read; the day is null', async () => {
    db.tables.weekly_plans.push(
      { ...plan([{ dayOfWeek: 1, name: 'Mine', steps: [step(5000)] }]), athlete_id: MATE },
      { ...plan([{ dayOfWeek: 1, name: 'Theirs', steps: [step(5000)] }]), coach_id: uid() },
    );
    const r = share({ plan_week_start: WEEK, plan_day: 1 });
    expect((await loadSummaries(db.client, [r])).get(r.id)).toBeNull();
  });

  it('a club week that was taken back, or whose send could not be read, is not named; a shared run keeps its own', async () => {
    db.tables.weekly_plans.push({ ...plan([{ dayOfWeek: 1, name: 'Tempo', steps: [step(5000)] }]), id: 'back', status: 'draft' });
    db.tables.weekly_plan_versions.push({ id: 'v', plan_id: 'back', state: 'unpublished', week_start: WEEK, athlete_id: null, published_at: '2026-11-28T00:00:00Z', source: null });
    db.tables.athlete_activities.push({ id: ACT, athlete_id: MATE, name: 'Morning run', distance: 10000 });
    const day = share({ plan_week_start: WEEK, plan_day: 1 }), ran = share({ activity_id: ACT });
    const ask = async (client: unknown) => { const out = await loadSummaries(client as never, [day, ran]); return [out.get(day.id), out.get(ran.id) != null]; };
    expect(await ask(db.client)).toEqual([null, true]);
    expect(swallowed).toEqual([]);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await ask({ from: (t: string) => { if (t === 'weekly_plan_versions') throw new Error('down'); return db.client.from(t); } })).toEqual([null, true]);
    expect(swallowed).toEqual(['workout-shares.plans']);
  });

  it('a day with no workout, or an unnamed one, is null', async () => {
    db.tables.weekly_plans.push(plan([{ dayOfWeek: 4, name: '', steps: [step(5000)] }]));
    const none = share({ plan_week_start: WEEK, plan_day: 5 });
    const unnamed = share({ plan_week_start: WEEK, plan_day: 4 });
    const out = await loadSummaries(db.client, [none, unnamed]);
    expect(out.get(none.id)).toBeNull();
    expect(out.get(unnamed.id)).toBeNull();
  });

  it('a plan day with only one of week/day set is not a plan row', async () => {
    const r = share({ plan_week_start: WEEK, plan_day: null });
    const out = await loadSummaries(db.client, [r]);
    expect(out.has(r.id)).toBe(false);
    expect(db.log.some((l) => l.table === 'weekly_plans')).toBe(false);
  });

  it('an activity is named only when it is the sender\'s own', async () => {
    db.tables.athlete_activities.push(
      { id: ACT, athlete_id: MATE, name: 'Morning run', distance: 10234 },
      { id: OTHERS_ACT, athlete_id: OTHER, name: 'Someone else', distance: 5000 },
    );
    const own = share({ activity_id: ACT });
    const notOwn = share({ activity_id: OTHERS_ACT });
    const gone = share({ activity_id: uid() });
    const out = await loadSummaries(db.client, [own, notOwn, gone]);
    expect(out.get(own.id)).toEqual({ title: 'Morning run', sub: '10.2 ק״מ' });
    expect(out.get(notOwn.id)).toBeNull();
    expect(out.get(gone.id)).toBeNull();
    // One read for all the activities, deduplicated.
    expect(db.log.filter((l) => l.table === 'athlete_activities')).toHaveLength(1);
  });

  it('an unnamed activity is a "ריצה" with no distance when it has none', async () => {
    db.tables.athlete_activities.push({ id: ACT, athlete_id: MATE, name: null, distance: null });
    const r = share({ activity_id: ACT });
    expect((await loadSummaries(db.client, [r])).get(r.id)).toEqual({ title: 'ריצה', sub: null });
  });

  it('best effort: a read that throws leaves the map empty and notes it', async () => {
    const broken = { from: () => { throw new Error('boom'); } } as never;
    const r = share({ activity_id: ACT });
    const out = await loadSummaries(broken, [r]);
    expect(out.size).toBe(0);
    expect(swallowed).toEqual(['workout-shares.summaries']);
  });

  it('a missing table reads as no data, not a throw', async () => {
    db = createMemoryDb({ schema: { athletes: ['id'] } });
    const p = share({ plan_week_start: WEEK, plan_day: 1 });
    const a = share({ activity_id: ACT });
    const out = await loadSummaries(db.client, [p, a]);
    expect(out.get(p.id)).toBeNull();
    expect(out.get(a.id)).toBeNull();
    expect(swallowed).toEqual([]);
  });
});

describe('handlers: early refusals', () => {
  const gate = async () => {
    const g = await shareGate(authed());
    if (g.denied) throw new Error('gate denied');
    return g;
  };

  it('listShares: an unknown box is 400 invalid_body', async () => {
    const res = await listShares(authed('http://x/api/workout-shares?box=all'), await gate());
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('invalid_body');
  });

  it('listShares: no shares table is 503 not_ready', async () => {
    const g = await gate();
    const noTable = createMemoryDb({ schema: { athletes: ['id', 'name', 'avatar_url'] } });
    const res = await listShares(authed('http://x/api/workout-shares?box=outgoing'), { ...g, db: noTable.client });
    expect(res.status).toBe(503);
  });

  it('respondToShare: a non-uuid id is 404 before any read', async () => {
    const g = await gate();
    const before = db.log.length;
    const res = await respondToShare(authed('http://x', { method: 'POST', body: '{"action":"join"}' }), g, 'not-a-uuid');
    expect(res.status).toBe(404);
    expect(db.log.length).toBe(before);
  });

  it('respondToShare: bad JSON and a bad action are 400', async () => {
    const g = await gate();
    const id = uid();
    const bad = await respondToShare(authed('http://x', { method: 'POST', body: '{' }), g, id);
    expect(bad.status).toBe(400);
    const wrong = await respondToShare(authed('http://x', { method: 'POST', body: '{"action":"joined"}' }), g, id);
    expect(wrong.status).toBe(400);
    expect((await wrong.json()).error).toMatch(/seen, join or decline/);
  });

  it('respondToShare: a share that does not exist is 404', async () => {
    const res = await respondToShare(authed('http://x', { method: 'POST', body: '{"action":"seen"}' }), await gate(), uid());
    expect(res.status).toBe(404);
  });
});
