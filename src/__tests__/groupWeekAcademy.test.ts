// One week for a level of the academy or for one coach's trainees, and another trainee's week as a draft (switch group_weeks).
// The real routes, week writer and watch sender, over a Garmin and a database in memory. Made-up people, nothing leaves here.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
let caller: Record<string, unknown>;
const later: Array<() => Promise<unknown>> = [];
vi.unmock('@/lib/notifications/send-approval-switch');
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn(async () => {}) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: () => Promise<unknown>) => { if (typeof f === 'function') later.push(f); } }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/academy/watch-failed-alert', () => ({ alertAcademyWatchFailed: async () => {} }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller }), requireStaff: async () => null, resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => { throw new Error('no Stream in tests'); } }));
vi.mock('@/lib/stream/unread', () => ({ streamUnreadForAthlete: async () => 0, streamUnreadForAthletes: async () => new Map() }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => null }));

const R = await import('@/app/api/plan-builder/group-week/route');
const C = await import('@/app/api/plan-builder/weeks/[week]/copy-last/route');
const jobs = await import('@/app/api/plan-builder/parse-jobs/route');
const { setPushDryRun } = await import('@/lib/push-dry-run');
const A = await import('@/lib/notifications/send-approval');

const WEEK = '2026-12-27', URL_ = 'http://x.test/api/plan-builder/group-week';
const DAN = '00000000-0000-4000-8000-00000000000d', GUY = '00000000-0000-4000-8000-00000000000e', T1 = '00000000-0000-4000-8000-0000000000a1', T2 = '00000000-0000-4000-8000-0000000000a2';
const MANAGER = { athleteId: 'boss', role: 'academy_manager', roles: ['academy_manager'], isStaff: true, isSuperUser: false };
const COACH = { athleteId: DAN, role: 'academy_coach', roles: ['academy_coach'], isStaff: true, isSuperUser: false };
/* eslint-disable @typescript-eslint/no-explicit-any */
const ask = async (r: Promise<Response>) => { const x = await r; return { status: x.status, ...(await x.json()) } as any; };
const get = (to?: string) => ask(R.GET(new Request(`${URL_}?week=${WEEK}${to ? `&to=${to}` : ''}`)));
const send = (method: 'PUT' | 'POST', to: string, b: object) => ask(R[method](new Request(URL_, { method, body: JSON.stringify({ week: WEEK, to, ...b }) })));
const run = (dayOfWeek: number, name: string, pace?: number) => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 6000, ...(pace ? { targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace } : { targetType: 'no_target' }) }] });
const PLAN = [run(1, 'שני קל'), run(3, 'רביעי')];
const flags = (...on: string[]) => { w.tables.feature_enablements = on.map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-01T00:00:00Z' })); A.resetSendApprovalMemo(); };
const plans = () => w.tables.weekly_plans.map((p) => p.athlete_id).sort();
const told = () => w.tables.scheduled_notifications.filter((r) => r.audience_type === 'athlete' && r.title_he && r.kind !== 'plan_told').map((r) => r.audience_id).sort();
const ids = (l: any[]) => l.map((p) => p.id).sort();
const week = (id: string, workouts: object[] = [run(1, 'שלה')], at = WEEK) =>
  w.tables.weekly_plans.push({ id: `p-${id}-${at}`, coach_id: w.tables.athletes[0].coach_id, athlete_id: id, week_start_date: at, parsed_workouts: { workouts }, status: 'pushed', created_at: '2026-12-20T00:00:00Z' });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  setPushDryRun(() => ({ ok: true }));
  later.length = 0; caller = MANAGER;
  w = watchWorld({
    schema: {
      athletes: ['gender', 'avatar_url', 'notification_prefs', 'is_test_account', 'last_seen_at', 'notifications_seen_at', 'created_at', 'academy_track'],
      scheduled_notifications: ['title_en', 'body_en', 'image_url', 'recur_interval', 'recur_unit', 'next_run_at', 'actor_athlete_id', 'object_id', 'dedup_key', 'survey_id', 'created_by', 'updated_at', 'read_at'],
      push_subscriptions: ['id', 'endpoint', 'p256dh', 'auth', 'athlete_id', 'created_at', 'last_success_at', 'user_agent'],
      push_deliveries: ['nid', 'athlete_id', 'subscription_id', 'kind', 'title', 'accepted', 'error'],
      academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
      academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile', 'active'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      plan_parse_jobs: ['id', 'week_start', 'input_kind', 'created_by', 'status', 'stage', 'started_at', 'finished_at', 'error', 'error_code', 'result', 'created_at'],
      plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at', 'release_requested_by', 'release_requested_at'],
    },
    unique: { app_settings: [['key']], scheduled_notifications: [['id']] },
  });
  for (const n of [4, 5, 9]) w.tables.academy_bands.push({ id: `b${n}`, band_number: n, name: `דבוקה ${n}`, goal: null, pace_profile: {}, active: true });
  const o = { is_academy: true, group_id: null, notification_prefs: { quietHours: { enabled: false } } };
  const t = (id: string, band: string | null, coach: string, more: object = {}) => w.runner(id, { ...o, academy_band_id: band, academy_coach_id: coach, ...more });
  t('a', 'b5', DAN); t('b', 'b5', DAN); t('c', 'b4', DAN, { garmin_auth: null });
  t('d', 'b9', DAN); t('own', 'b5', DAN); t('net', 'b5', DAN, { academy_track: 'online' }); t('none', null, DAN);
  t('other', 'b5', GUY);
  for (const id of [DAN, GUY, 'boss', 'guest']) w.runner(id, { is_academy: false, garmin_auth: null, group_id: null, role: 'academy_coach' });
  week('own');
  flags('group_weeks');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(() => setPushDryRun(null));

it('whom one may write a week for: a coach has their own trainees alone, and no level of others', async () => {
  const all = await get();
  expect(all.levels).toEqual([{ to: 'level:4', name: 'רמה 4', trainees: 1 }, { to: 'level:5', name: 'רמה 5', trainees: 4 }, { to: 'level:9', name: 'רמה 9', trainees: 1 }]);
  expect(all.coaches.map((c: any) => [c.to, c.trainees, c.mine])).toEqual(expect.arrayContaining([[`coach:${DAN}`, 7, false], [`coach:${GUY}`, 1, false]]));
  caller = COACH;
  const mine = await get();
  expect([mine.levels.map((l: any) => l.trainees), mine.coaches.map((c: any) => [c.to, c.mine])]).toEqual([[1, 3, 1], [[`coach:${DAN}`, true]]]);
  expect(await get(`coach:${GUY}`)).toMatchObject({ status: 403, code: 'not_yours' });
  expect(await send('PUT', `coach:${GUY}`, { rev: null, workouts: PLAN })).toMatchObject({ status: 403, code: 'not_yours' });
  expect(w.tables.plan_parse_jobs).toEqual([]);
});

it('one level: the draft reaches nobody, the publish gives each their own week, and whoever has one keeps it', async () => {
  const d = await send('PUT', 'level:5', { rev: null, workouts: PLAN });
  expect(d).toMatchObject({ status: 200, rev: 1, from: 'draft', canPublish: true });
  expect([ids(d.gets), ids(d.ownWeek), ids(d.online)]).toEqual([['a', 'b', 'other'], ['own'], ['net']]);
  expect([plans(), told(), onAccount()]).toEqual([['own'], [], []]);
  expect((await ask(jobs.GET(new Request(`http://x.test/p?week=${WEEK}`) as any))).jobs ?? []).toEqual([]);
  const p = await send('POST', 'level:5', { rev: 1, send: true, notify: true });
  expect(p).toMatchObject({ status: 200, out: true, canPublish: false });
  expect([ids(p.publication.got), p.publication.missing]).toEqual([['a', 'b', 'other'], []]);
  expect([plans(), told()]).toEqual([['a', 'b', 'other', 'own'], ['a', 'b', 'other']]);
  expect(w.tables.weekly_plans.find((x) => x.athlete_id === 'own')!.parsed_workouts).toEqual({ workouts: [run(1, 'שלה')] });
  expect(await send('POST', 'level:5', { rev: p.rev, send: true, notify: true })).toMatchObject({ status: 409, code: 'nobody' });
  expect(await send('PUT', 'level:5', { rev: p.rev, workouts: [] })).toMatchObject({ status: 409, code: 'already_published' });
  expect(told()).toEqual(['a', 'b', 'other']);
});

it('one coach\'s trainees: every level of theirs, and nobody else\'s', async () => {
  caller = COACH;
  const d = await send('PUT', `coach:${DAN}`, { rev: null, workouts: PLAN });
  expect(ids(d.gets)).toEqual(['a', 'b', 'c', 'd', 'net', 'none']);
  expect(ids((await send('POST', `coach:${DAN}`, { rev: 1, send: false, notify: false })).publication.got)).toEqual(['a', 'b', 'c', 'd', 'net', 'none']);
  expect([plans(), told(), onAccount()]).toEqual([['a', 'b', 'c', 'd', 'net', 'none', 'own'], [], []]);
});

it('a body that is not clear is refused, and a workout with no day too', async () => {
  const d = await send('PUT', 'level:5', { rev: null, workouts: PLAN });
  expect(await send('POST', 'level:5', { rev: d.rev, send: true })).toMatchObject({ status: 400, code: 'bad_body' });
  expect(await send('PUT', 'level:5', { rev: d.rev, workouts: [{ ...run(1, 'x'), dayOfWeek: 9 }] })).toMatchObject({ status: 400, code: 'bad_day' });
  expect((await get('level:77')).status).toBe(403);
  expect((await get('pack:7')).status).toBe(400);
});

describe('another trainee\'s week, as a draft', () => {
  const copy = (b: object, who = T2) => ask(C.POST(new Request(`http://x.test/c?athleteId=${who}`, { method: 'POST', body: JSON.stringify(b) }) as any, { params: Promise.resolve({ week: WEEK }) }));
  beforeEach(() => {
    const o = { is_academy: true, group_id: null, academy_band_id: 'b5' };
    w.runner(T1, { ...o, academy_coach_id: DAN }); w.runner(T2, { ...o, academy_coach_id: DAN });
    week(T1, [run(2, 'של האחר', 300)], '2026-12-20');
  });

  it('it is this trainee\'s draft, and nothing is published, sent or told', async () => {
    caller = COACH;
    const before = plans();
    const r = await copy({ from: { athleteId: T1, week: '2026-12-20' } });
    expect(r).toMatchObject({ status: 200, copiedFrom: 'trainee', draft: { state: 'draft', athlete_id: T2 } });
    expect(r.draft.body.workouts.map((x: any) => [x.dayOfWeek, x.name])).toEqual([[2, 'של האחר']]);
    expect([plans(), told(), onAccount()]).toEqual([before, [], []]);
  });

  it('only of a trainee the coach may open too, and only a week that is there', async () => {
    caller = COACH;
    expect(await copy({ from: { athleteId: T1, week: WEEK } })).toMatchObject({ status: 404, code: 'empty_source' });
    w.tables.athletes.find((a) => a.id === T1)!.academy_coach_id = GUY;
    expect((await copy({ from: { athleteId: T1, week: '2026-12-20' } })).status).toBe(403);
    flags();
    expect(await copy({ from: { athleteId: T1, week: '2026-12-20' } })).toMatchObject({ status: 404, code: 'feature_off' });
    expect(w.tables.weekly_plan_versions.filter((v) => v.athlete_id === T2)).toEqual([]);
  });
});
