// The easy week of a club runner (question 28): who is offered one, who may see it, what the runner and a pack leader are told, and what a run is
// compared with. The sends are in easyWeekSends.test.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ caller: {} as Record<string, unknown>, on: true, push: vi.fn(async (..._a: unknown[]): Promise<{ status: string }> => ({ status: 'ok' })), me: 'a', noLease: false, dropped: 0 }));
vi.mock('next/cache', () => ({ revalidateTag: () => { h.dropped += 1; } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }), requireStaffCaller: async () => ({ denied: null, caller: h.caller }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), requireTraineeAccess: async () => ({ denied: new Response('{}', { status: 403 }) }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireAthlete: async () => ({ ok: true, user: { athleteId: h.me } }) }));
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async (f: string) => f === 'easy_week_club' && h.on }));
vi.mock('@/lib/watch/own-week', () => ({ pushOwnWeek: h.push }));

const route = await import('@/app/api/staff/easy-week/route');
const self = await import('@/app/api/easy-week/route');
const { FEATURES, isAdminOnlyFeature, isPersonalFeature, SERVER_READ_FEATURES } = await import('@/lib/features/flags');
const { buildMemberStatus, ownWeekIds } = await import('@/lib/packs/leader-status');
const { planOutsideFrom } = await import('@/lib/watch/monitor-only');
const { EASY_WEEK_NOTICES } = await import('@/lib/plans/easy-week-notices');
const { matchAthleteActivities, resetProviderPlanProbe } = await import('@/lib/plans/match-athlete-activities');
const { EasyNotRead, forgetEasyUse } = await import('@/lib/watch/easy-hold');
const needsYou = await import('@/app/api/admin/needs-you/route');
const enablements = await import('@/app/api/features/[feature]/enablements/route');
const planWeek = await import('@/app/api/plans/week/route');
const { NextRequest } = await import('next/server');
const { clearYouthCache } = await import('@/lib/youth/world');
const { readDays } = await import('@/lib/plans/easy-week');
const { COACH_ID } = await import('@/lib/constants');

const A = '00000000-0000-4000-8000-00000000000a';
const COACH = { isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'], athleteId: 'coach' };
const DAYS = { 0: 30, 2: 40, 5: 45 };
const START = { athleteId: A, action: 'start', days: DAYS, start: 'tomorrow', weeks: 2 };
const get = async (id = A) => { const r = await route.GET(new Request(`http://x?athleteId=${id}`)); return { status: r.status, ...(await r.json()) }; };
const post = async (body: object) => { const r = await route.POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) })); return { status: r.status, ...(await r.json()) }; };
const runner = (o: object = {}) => { db.tables.athletes = [{ id: A, status: 'active', is_academy: false, is_youth: false, group_id: 'g1', birth_date: '1990-01-01', garmin_auth: null, ...o }] as never; };
const week = (id: string, who: string | null, name: string, from = '2026-12-20') => db.tables.weekly_plans.push({ id, coach_id: 'x', week_start_date: from, athlete_id: who, status: 'pushed', created_at: '2026-12-19T00:00:00Z', parsed_workouts: { workouts: [2, 4, 5].map((d) => ({ dayOfWeek: d, name, workoutKey: `day-${d}-part-1-single`, expectedDistanceM: 16000, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 16000, targetType: 'no_target' }] })) } } as never);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T10:00:00Z') }); // Wednesday
  for (const k of ['info', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  Object.assign(h, { caller: COACH, on: true, me: A, noLease: false }); h.push.mockClear(); h.push.mockImplementation(async () => ({ status: 'ok' }));
  resetProviderPlanProbe(); forgetEasyUse(); clearYouthCache();
  db = createMemoryDb({ schema: {
    athletes: ['id', 'name', 'approved', 'status', 'is_academy', 'is_youth', 'group_id', 'birth_date', 'garmin_auth'],
    groups: ['id', 'name'],
    signup_requests: ['id', 'created_at', 'athlete_id', 'status', 'source'], feedback: ['id', 'status', 'category'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
    weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'body'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    feature_enablement_audit: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'previous', 'set_by', 'set_by_name', 'set_at'],
    pack_attendance: ['athlete_id', 'session_date', 'status'],
    athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'activity_type', 'activity_name', 'garmin_workout_id', 'provider_plan_id', 'created_at'],
    workout_deliveries: ['id', 'workout_date', 'plan_id', 'athlete_id', 'garmin_workout_id', 'workout_key', 'device_confirmed_at', 'provider', 'provider_plan_id', 'status', 'error_message', 'superseded_at', 'created_at'],
    activity_plan_matches: ['id', 'activity_id', 'athlete_id', 'weekly_plan_id', 'workout_key', 'group_number', 'match_method', 'score', 'evidence', 'ran_lane', 'created_at'],
  } });
  // The lease one start holds against another (cron_lock, migration 355).
  const leases = new Map<string, string>();
  (db.client as { rpc: unknown }).rpc = async (fn: string, a: { p_name: string; p_holder: string }) => {
    if (fn === 'cron_lock_release') { if (leases.get(a.p_name) === a.p_holder) leases.delete(a.p_name); return { data: true, error: null }; }
    if (h.noLease) return { data: null, error: { code: 'down' } };
    if (leases.has(a.p_name)) return { data: false, error: null };
    leases.set(a.p_name, a.p_holder);
    return { data: true, error: null };
  };
  runner();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('one switch, off, for admins alone; the state itself is a list of people', () => {
  expect(FEATURES.easy_week_club.defaultEnabled).toBe(false);
  expect(FEATURES.easy_week_club_person.defaultEnabled).toBe(false);
  expect([isAdminOnlyFeature('easy_week_club'), isAdminOnlyFeature('easy_week_club_person'), isPersonalFeature('easy_week_club_person')]).toEqual([true, true, true]);
  // What only the server asks is not told to an app.
  expect(SERVER_READ_FEATURES).toContain('easy_week_club_person');
});

describe('who is offered one', () => {
  it('a runner of a pack', async () => { expect(await get()).toMatchObject({ status: 200, offered: true, on: false }); });
  it.each([
    ['an academy trainee', { is_academy: true }], ['somebody with no pack', { group_id: null }], ['under 21', { birth_date: '2008-01-01' }],
    ['marked as youth', { is_youth: true }], ['no birth date', { birth_date: null }], ['not active', { status: 'pending' }],
  ])('not %s, and a start is refused', async (_n, o) => {
    runner(o);
    if (_n === 'an academy trainee') h.caller = { ...COACH, isSuperUser: true, role: 'admin', roles: ['admin'] };
    expect(await get()).toMatchObject({ status: 200, offered: false });
    expect(await post(START)).toMatchObject({ status: 409, error: 'not_offered' });
    expect(db.tables.feature_enablements).toEqual([]);
    expect(h.push).not.toHaveBeenCalled();
  });
  it('the switch is off: there is no such page. Somebody on one is still seen and returned', async () => {
    h.on = false;
    expect(await get()).toMatchObject({ status: 404 });
    expect(await post(START)).toMatchObject({ status: 404 });
    h.on = true; await post(START); h.on = false;
    expect(await get()).toMatchObject({ status: 200, offered: false, on: true });
    expect(await post({ athleteId: A, action: 'extend', weeks: 2 })).toMatchObject({ status: 409 });
    expect(await post({ athleteId: A, action: 'return' })).toMatchObject({ status: 200, on: false });
  });
});

describe('who may see and change it', () => {
  it.each([
    ['a pack leader who is not staff', { isStaff: false, isSuperUser: false, role: 'runner', roles: ['pack_leader'], athleteId: 'leader' }],
    ['another runner', { isStaff: false, isSuperUser: false, role: 'runner', roles: [], athleteId: 'other' }],
    ['the runner', { isStaff: false, isSuperUser: false, role: 'runner', roles: [], athleteId: A }],
    ['an academy coach', { isStaff: true, isSuperUser: false, role: 'academy_coach', roles: ['academy_coach'], athleteId: 'ac' }],
  ])('not %s', async (_n, caller) => {
    h.caller = caller;
    for (const out of [await get(), await post(START), await post({ athleteId: A, action: 'return' })]) expect(out.status).toBe(403);
    expect(db.tables.feature_enablements).toEqual([]);
  });
  it('somebody who looks as another person changes nothing', async () => {
    h.caller = { ...COACH, viewingAsBy: 'admin' };
    expect(await post(START)).toMatchObject({ status: 403, code: 'view_as_read_only' });
  });
  it('the state could not be read: said so, not "no easy week"', async () => {
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => { if (t === 'feature_enablements') throw new Error('down'); return from(t); }) as never;
    expect(await get()).toMatchObject({ status: 503, code: 'not_read' });
  });
  it('an action that was done and could not be read after it is not "nothing was done"; one that could not begin still is', async () => {
    const from = db.client.from.bind(db.client);
    // Only the read after the action asks who came to practice.
    const down = (table: string) => { db.client.from = ((t: string) => { if (t === table) throw new EasyNotRead(); return from(t); }) as never; };
    down('feature_enablements');
    expect(await post(START)).toMatchObject({ status: 503, code: 'not_read' });
    expect(db.tables.weekly_plans).toEqual([]);
    down('pack_attendance');
    const out = await post(START);
    expect(out).toEqual({ status: 500, error: 'failed', code: 'done_not_read' });
    expect(db.tables.feature_enablements).toMatchObject([{ scope_id: A, enabled: true }]);
    db.client.from = from as never;
    expect(await get()).toMatchObject({ status: 200, on: true });
  });
});

describe('what may be asked', () => {
  it.each([
    ['2 days', { days: { 0: 30, 1: 30 } }], ['6 days', { days: { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 } }], ['no minutes', { days: { 0: 30, 2: 0, 5: 45 } }], ['part of a minute', { days: { 0: 30, 2: 1.5, 5: 45 } }],
    ['another start', { start: 'today' }], ['no weeks', { weeks: 0 }], ['5 weeks', { weeks: 5 }],
  ])('%s: refused, and nothing is written', async (_n, o) => {
    expect(await post({ ...START, ...o })).toMatchObject({ status: 400 });
    expect(db.tables.weekly_plans).toEqual([]);
  });
  it('days are read as they were written', () => { expect(readDays({ '0': 30, '2': 40, '5': 45 })).toEqual(DAYS); });
});

it('start, more weeks, return: each drops the saved copies of the plans, so the board has it at once', async () => {
  for (const body of [START, { athleteId: A, action: 'extend', weeks: 1 }, { athleteId: A, action: 'return' }]) {
    h.dropped = 0;
    expect((await post(body)).status).toBe(200);
    expect(h.dropped).toBeGreaterThan(0);
  }
});

it('start, more weeks, return: what staff see', async () => {
  expect(await post(START)).toMatchObject({ status: 200, on: true, from: '2026-12-24', checkOn: '2027-01-02', due: false, days: DAYS, watch: 'sent' });
  expect(await post(START)).toMatchObject({ status: 409, error: 'already_on' });
  expect(await post({ athleteId: A, action: 'extend', weeks: 2 })).toMatchObject({ status: 200, checkOn: '2027-01-16', from: '2026-12-24' });
  h.push.mockImplementation(async () => ({ status: 'garmin-not-connected' }));
  expect(await post({ athleteId: A, action: 'send' })).toMatchObject({ status: 200, watch: 'none' });
  expect(await post({ athleteId: A, action: 'return' })).toMatchObject({ status: 200, on: false });
  expect(await post({ athleteId: A, action: 'return' })).toMatchObject({ status: 409, error: 'not_on' });
});

describe('two at the same moment', () => {
  const own = () => db.tables.weekly_plans.filter((p) => p.athlete_id === A);
  it('two starts: one of them writes the weeks, once, and the other changes nothing', async () => {
    const out = await Promise.all([post(START), post({ ...START, days: { 1: 60, 3: 60, 5: 60 } })]);
    expect(out.map((o) => o.status).sort()).toEqual([200, 409]);
    expect(out.find((o) => o.status === 409)).toMatchObject({ error: 'busy' });
    expect(own().map((p) => p.week_start_date).sort()).toEqual(['2026-12-20', '2026-12-27']);
    expect(await get()).toMatchObject({ on: true, days: DAYS });
  });
  it('two "more weeks": the weeks are added once', async () => {
    await post(START);
    const out = await Promise.all([1, 2].map(() => post({ athleteId: A, action: 'extend', weeks: 1 })));
    expect(out.map((o) => o.status).sort()).toEqual([200, 409]);
    expect(own()).toHaveLength(3);
  });
  it('the lease does not answer: nothing is started', async () => {
    h.noLease = true;
    expect(await post(START)).toMatchObject({ status: 409, error: 'busy' });
    expect([own(), db.tables.feature_enablements]).toEqual([[], []]);
  });
});

describe('the day to look again has come and nobody decided', () => {
  const needs = async () => (await needsYou.GET(new Request('http://x'))).json();
  const ADMIN = { isStaff: true, isSuperUser: false, role: 'admin', roles: ['admin'], athleteId: 'admin' };
  beforeEach(async () => { runner({ name: 'נגה סיפור' }); await post(START); });
  it('the answer names a runner, so nothing keeps a copy of it', async () => { expect((await needsYou.GET(new Request('http://x'))).headers.get('cache-control')).toBe('private, no-store'); });
  it('the day before: not yet. On the day and after it: the card and the list say so, until it is decided', async () => {
    vi.setSystemTime(new Date('2027-01-01T10:00:00Z'));
    expect(await get()).toMatchObject({ due: false });
    expect(await needs()).toEqual({ join: 0, joinOldestDays: 0, reports: 0 });
    vi.setSystemTime(new Date('2027-01-05T10:00:00Z'));
    expect(await get()).toMatchObject({ due: true });
    for (const who of [COACH, ADMIN]) { h.caller = who; expect((await needs()).easyDue).toEqual([{ athleteId: A, name: 'נגה סיפור', checkOn: '2027-01-02' }]); }
    await post({ athleteId: A, action: 'extend', weeks: 1 });
    expect(await needs()).not.toHaveProperty('easyDue');
    vi.setSystemTime(new Date('2027-01-20T10:00:00Z'));
    expect(await needs()).toHaveProperty('easyDue');
    await post({ athleteId: A, action: 'return' });
    expect(await needs()).not.toHaveProperty('easyDue');
  });
  it('only for whoever may mark their injury, and never somebody under 21', async () => {
    vi.setSystemTime(new Date('2027-01-05T10:00:00Z'));
    h.caller = { ...COACH, role: 'academy_coach', roles: ['academy_coach'] };
    expect(await needs()).not.toHaveProperty('easyDue');
    h.caller = COACH;
    runner({ name: 'x', birth_date: '2008-01-01' });
    expect(await needs()).not.toHaveProperty('easyDue');
  });
  it('not read, and nobody has or had one: nothing is said of it', async () => {
    db.tables.feature_enablements = [] as never; forgetEasyUse();
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => { if (t === 'feature_enablements') throw new Error('down'); return from(t); }) as never;
    expect(await needs()).toEqual({ join: 0, joinOldestDays: 0, reports: 0 });
  });
  it('not read: said, and the rest of the list is there', async () => {
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => { if (t === 'feature_enablements') throw new Error('down'); return from(t); }) as never;
    expect(await needs()).toEqual({ join: 0, joinOldestDays: 0, reports: 0, easyUnknown: true });
  });
});

describe('the week page', () => {
  const ME = { isStaff: false, isSuperUser: false, role: 'runner', roles: [], athleteId: A };
  const page = async (from: string, q = '&lane=mine') => (await planWeek.GET(new NextRequest(`http://x/api/plans/week?weekStart=${from}${q}`))).json();
  it('after the last week that was written it is empty, as the watch is, and not the pack\'s plan; after the return it is the pack\'s', async () => {
    for (const [i, from] of ['2026-12-20', '2026-12-27', '2027-01-03'].entries()) { week(`c${i}`, null, 'pack', from); Object.assign(db.tables.weekly_plans.at(-1)!, { coach_id: COACH_ID }); }
    h.caller = ME;
    expect((await page('2027-01-03', ''))).toMatchObject({ hasPlan: true, ownPlan: false });
    h.caller = COACH; await post(START); h.caller = ME;
    vi.setSystemTime(new Date('2027-01-05T10:00:00Z'));
    expect(await page('2026-12-27')).toMatchObject({ hasPlan: true, ownPlan: true });
    for (const q of ['&lane=mine', '']) expect(await page('2027-01-03', q)).toMatchObject({ hasPlan: false, sessions: [] });
    h.caller = COACH; await post({ athleteId: A, action: 'return' }); h.caller = ME;
    expect(await page('2027-01-03', '')).toMatchObject({ hasPlan: true, ownPlan: false });
  });
});

it('the switches screen does not set who is on one: that is done with the weeks and the watch, on the runner\'s page', async () => {
  h.caller = { ...COACH, isSuperUser: true, role: 'admin', roles: ['admin'] };
  for (const enabled of [true, false, null]) {
    const r = await enablements.PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ scopeType: 'athlete', scopeId: A, enabled }) }), { params: Promise.resolve({ feature: 'easy_week_club_person' }) });
    expect([r.status, (await r.json()).code]).toEqual([409, 'not_here']);
  }
  expect(db.tables.feature_enablements).toEqual([]);
});

it('the runner is told that there is one and from when, and no reason and no day to look again', async () => {
  await post(START);
  const r = await self.GET(new Request('http://x'));
  expect(await r.json()).toEqual({ on: true, from: '2026-12-24' });
});

describe('beside it the runner is told', () => {
  const mine = async () => (await self.GET(new Request('http://x'))).json();
  const at = (day: string) => vi.setSystemTime(new Date(`${day}T10:00:00Z`));
  const over = () => post({ athleteId: A, action: 'return' });

  it('that the pack\'s workouts are back, on the first day of them only, and of the watch only when it is known', async () => {
    runner({ garmin_auth: { a: 1 } });
    week('club', null, 'club', '2026-12-27'); await post(START); at('2026-12-27'); await over();
    expect(await mine()).toEqual({ on: false, from: null }); // today is still the easy week's
    at('2026-12-28');
    expect(await mine()).toEqual({ on: false, from: null, back: '2026-12-28', backOnWatch: false });
    h.on = false;
    expect(await mine()).toEqual({ on: false, from: null });
    h.on = true; at('2026-12-29');
    expect(await mine()).toEqual({ on: false, from: null });
  });
  it('nothing of a return, when it was called off before it began or they left the pack', async () => {
    await post(START); await over();
    expect(await mine()).toEqual({ on: false, from: null });
    at('2026-12-24');
    expect(await mine()).toEqual({ on: false, from: null });
    await post(START); at('2026-12-27'); await over(); at('2026-12-28');
    runner({ is_academy: true });
    expect(await mine()).toEqual({ on: false, from: null });
  });
  it('nothing of an earlier easy week\'s end, while the weeks of a new one are not written yet', async () => {
    await post(START); at('2026-12-29'); await over(); at('2027-01-05');
    Object.assign(db.tables.feature_enablements.find((r) => r.feature === 'easy_week_club_person')!, { enabled: true, set_at: '2027-01-05T10:00:00.000Z' });
    expect(await mine()).toEqual({ on: true, from: '2026-12-24' });
  });
  it('that nothing is written for this week, after the last one and with nobody\'s decision', async () => {
    await post(START); at('2027-01-02');
    expect(await mine()).toEqual({ on: true, from: '2026-12-24' });
    at('2027-01-05');
    const none = { on: true, from: '2026-12-24', noRuns: { from: '2027-01-03', to: '2027-01-09' } };
    expect(await mine()).toEqual(none);
    h.on = false;
    expect(await mine()).toEqual({ on: true, from: '2026-12-24' });
    h.on = true; week('race', A, 'race', '2027-01-03'); // staff wrote something for them
    Object.assign(db.tables.weekly_plans.at(-1)!, { coach_id: COACH_ID });
    expect(await mine()).toEqual({ on: true, from: '2026-12-24' });
  });
});

describe('a pack leader', () => {
  const member = { athleteId: A, name: 'x', avatarUrl: null };
  it('sees "a plan of their own" and no reason; the others as before', async () => {
    await post(START);
    const own = await ownWeekIds(db.client as never, [A, 'b'], '2026-12-20');
    expect([...own]).toEqual([A]);
    const build = (ids: Set<string>) => buildMemberStatus([member, { ...member, athleteId: 'b' }] as never, [{ day: 2, date: '2026-12-22' }] as never, new Map(), new Map(), '2026-12-23', new Set(), ids);
    const [a, b] = build(own);
    expect(a).toMatchObject({ noMarks: 'own_week', days: [], doneCount: 0, dueCount: 0 });
    expect(b).toEqual(build(new Set())[1]);
    expect(JSON.stringify(a)).not.toMatch(/injur|easy|פציע|קל/i);
  });
  it('the same words for a race week, and only with the switch', async () => {
    db.tables.weekly_plans.push({ id: 'r', athlete_id: A, week_start_date: '2026-12-20', status: 'draft', created_at: '2026-12-19', parsed_workouts: { manual: true, personalDays: [5], workouts: [] } } as never);
    expect([...await ownWeekIds(db.client as never, [A], '2026-12-20')]).toEqual([A]);
    h.on = false;
    expect([...await ownWeekIds(db.client as never, [A], '2026-12-20')]).toEqual([]);
  });
});

it('a run is compared with the easy run, never with the pack\'s, and the pack\'s own runner with the pack\'s', async () => {
  week('club', null, 'pack'); week('club2', null, 'pack', '2026-12-27');
  db.tables.athletes.push({ id: 'b', status: 'active', is_academy: false, is_youth: false, group_id: 'g1', birth_date: '1990-01-01' } as never);
  const club = JSON.stringify(db.tables.weekly_plans);
  await post(START);
  const run = (id: string, who: string, day: string, m: number, s: number) => ({ id, athlete_id: who, start_time: `${day}T06:00:00Z`, distance: m, duration: s, activity_type: 'running', activity_name: 'Run', garmin_workout_id: null, provider_plan_id: null });
  db.tables.athlete_activities.push(run('r1', A, '2026-12-25', 7000, 2700) as never, run('r2', A, '2026-12-29', 6500, 2400) as never, run('r3', 'b', '2026-12-25', 16000, 5000) as never);
  vi.setSystemTime(new Date('2026-12-30T10:00:00Z'));
  await matchAthleteActivities(db.client, A); await matchAthleteActivities(db.client, 'b');
  const of = (id: string) => db.tables.activity_plan_matches.find((m) => m.activity_id === id);
  const mine = (from: string) => db.tables.weekly_plans.find((p) => p.athlete_id === A && p.week_start_date === from)!.id;
  // Friday's 45 minutes and Tuesday's 40, of the runner's own weeks.
  expect(of('r1')).toMatchObject({ weekly_plan_id: mine('2026-12-20'), workout_key: expect.stringMatching(/^day-5/) });
  expect(of('r2')).toMatchObject({ weekly_plan_id: mine('2026-12-27'), workout_key: expect.stringMatching(/^day-2/) });
  expect(of('r3')).toMatchObject({ weekly_plan_id: 'club' });
  expect(JSON.stringify(db.tables.weekly_plans.filter((p) => !p.athlete_id))).toBe(club);
});

it('after the last week that was written, the club\'s week is still not theirs to be judged by', async () => {
  expect((await planOutsideFrom(db.client as never, [A])).size).toBe(0);
  await post(START);
  expect(await planOutsideFrom(db.client as never, [A, 'b'])).toEqual(new Map([[A, '2026-12-27']]));
  await post({ athleteId: A, action: 'return' });
  expect((await planOutsideFrom(db.client as never, [A])).size).toBe(0);
});

it('the two notices are written, say nothing of an injury, and nothing sends them', () => {
  const text = [EASY_WEEK_NOTICES.started, EASY_WEEK_NOTICES.returned].flatMap((n) => [n.he.title, n.he.body('3.1'), n.en.title, n.en.body('3.1')]).join(' ');
  expect(text).not.toMatch(/פציע|פצוע|injur/i);
  const src = join(__dirname, '..');
  const users = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__') && readFileSync(join(src, f), 'utf8').includes('easy-week-notices'));
  expect(users).toEqual([]);
});
