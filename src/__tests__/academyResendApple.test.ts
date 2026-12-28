// "Send to everybody who is ready" of the academy (POST /api/academy/dispatch/resend, one request for each trainee): `academy_resend_apple` puts
// the saved week in the queue of an iPhone too, and `partOfMany` keeps the messages of them all in ONE question while `send_approval_gate` is on.
// The real route, senders, transport, minute job and approval over a Garmin and a database in memory. Made-up people, nothing leaves here.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
let user: object;
vi.unmock('@/lib/notifications/send-approval-switch');
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn(async () => {}) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/academy/watch-failed-alert', () => ({ alertAcademyWatchFailed: async () => {} }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), requireTraineeAccess: async (_r: unknown, id: string) => ({ denied: null, caller: { athleteId: 'coach' }, pair: { athleteId: id, isAcademy: true, academyBandId: null, academyPaceOffsetSec: null } }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => true }));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => { throw new Error('no Stream in tests'); } }));
vi.mock('@/lib/stream/unread', () => ({ streamUnreadForAthlete: async () => 0, streamUnreadForAthletes: async () => new Map() }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => null }));
vi.mock('@/lib/cron/auth', async (orig) => ({ ...(await orig<object>()), cronAuthDenied: () => null }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));

const { POST } = await import('@/app/api/academy/dispatch/resend/route');
const { setPushDryRun } = await import('@/lib/push-dry-run');
const A = await import('@/lib/notifications/send-approval');
const cron = await import('@/app/api/cron/notifications/route');
const list = await import('@/app/api/admin/send-approvals/route');
const answer = await import('@/app/api/admin/send-approvals/[id]/route');

const { WATCH_TABLES } = await import('@/lib/watch/schema');
const { FEATURES, isAdminOnlyFeature } = await import('@/lib/features/flags');

const OWNER = { isSuperUser: true, name: 'the owner', email: SUPER_USER_EMAIL, athleteId: 'owner' };
const phones: string[] = [];
const at = (min: number) => { vi.setSystemTime(NOW.getTime() + min * 60_000); A.resetSendApprovalMemo(); };
const run = async (min: number) => { at(min); expect((await cron.GET(new Request('http://x.test/api/cron/notifications') as never)).status).toBe(200); };
const got = () => phones.filter((p) => p !== 'owner').sort();
const inbox = () => w.tables.scheduled_notifications.filter((r) => r.audience_type === 'athlete' && r.audience_id !== 'owner' && r.title_he);
const told = () => inbox().map((r) => `${r.audience_id} ${r.kind}`).sort();
type Item = { id: string; version: string; state: string; title: string; text: string; titleEn: string; audience: { total: number; roles: object[] } };
const items = async (): Promise<Item[]> => { user = OWNER; return (await (await list.GET(new Request('http://x.test'))).json()).items; };
const say = async (i: Item, a: 'approve' | 'stop') => { user = OWNER; expect((await answer.POST(new Request('http://x.test', { method: 'POST', body: JSON.stringify({ answer: a, version: i.version }) }), { params: Promise.resolve({ id: i.id }) })).status).toBe(200); };
const flags = (...on: string[]) => { w.tables.feature_enablements = on.map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-01T00:00:00Z' })); A.resetSendApprovalMemo(); };
const press = async (athleteId: string, o: object = {}) => {
  const r = await POST(new Request('http://x/api/academy/dispatch/resend', { method: 'POST', body: JSON.stringify({ athleteId, weekStart: WEEK, ...o }) }));
  return { status: r.status, ...(await r.json()) } as Record<string, unknown>;
};
const queue = () => w.tables.workout_deliveries.filter((r) => r.provider === 'apple' && !r.superseded_at);
const phoneOf = (id: string) => w.tables.athlete_devices.push({ athlete_id: id, revoked_at: null, scheduler_authorized: true });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  phones.length = 0;
  setPushDryRun((d) => { phones.push(d.subscriptionId.replace('d-', '')); return { ok: true }; });
  w = watchWorld({
    schema: {
      athletes: ['gender', 'avatar_url', 'notification_prefs', 'is_test_account', 'last_seen_at', 'notifications_seen_at', 'created_at'],
      scheduled_notifications: ['title_en', 'body_en', 'image_url', 'recur_interval', 'recur_unit', 'next_run_at', 'actor_athlete_id', 'object_id', 'dedup_key', 'survey_id', 'created_by', 'updated_at', 'read_at'],
      push_subscriptions: ['id', 'endpoint', 'p256dh', 'auth', 'athlete_id', 'created_at', 'last_success_at', 'user_agent'],
      athlete_follows: ['follower_id', 'followee_id'], athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id'],
      push_deliveries: ['nid', 'athlete_id', 'subscription_id', 'kind', 'title', 'accepted', 'error'],
      athlete_devices: ['athlete_id', 'revoked_at', 'scheduler_authorized'],
      academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
      academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile'], academy_workout_library: ['id', 'use_count', 'last_used_at'],
    },
    unique: { app_settings: [['key']], scheduled_notifications: [['id']] },
  });
  const o = { notification_prefs: { quietHours: { enabled: false } } };
  for (const id of ['a', 'b', 'c']) {
    w.runner(id, { ...o, is_academy: true, ...(id === 'c' ? { garmin_auth: null } : {}) });
    w.tables.academy_tests.push({ id: `t-${id}`, athlete_id: id, test_date: '2026-12-01', protocol: '30min', duration_sec: 1800, distance_m: 6500, excluded_reason: null, status: 'approved' });
  }
  w.runner('owner', { ...o, role: 'admin', email: SUPER_USER_EMAIL, garmin_auth: null, group_id: null });
  w.tables.push_subscriptions = w.tables.athletes.map((a) => ({ id: `d-${a.id}`, endpoint: `https://x.test/${a.id}`, p256dh: 'k', auth: 'a', athlete_id: a.id, created_at: '2026-11-30T00:00:00Z', last_success_at: '2026-12-01T09:00:00Z', user_agent: 'ua' }));
  for (const id of ['a', 'b', 'c']) w.plan(id, [1, 4, 5], 'טמפו');
  w.runner('coach', { ...o, role: 'coach', garmin_auth: null }); phoneOf('c');
  flags('academy_resend_apple');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(() => setPushDryRun(null));

it('the switches: off by default, for an admin alone', () => {
  for (const f of ['academy_resend_apple', 'watch_changed_days_only'] as const) { expect(FEATURES[f].defaultEnabled).toBe(false); expect(isAdminOnlyFeature(f)).toBe(true); }
});

it('off: Garmin gets the week and is told, an Apple Watch is "not connected", as on the commit before this one', async () => {
  flags();
  const all = [await press('a'), await press('b'), await press('c')];
  expect(all.map((r) => r.status)).toEqual([200, 200, 409]);
  expect(all[2].error).toBe('garmin-not-connected');
  expect([queue(), told()]).toEqual([[], ['a plan_pushed', 'b plan_pushed']]);
  const inboxed = inbox().map((r) => [r.audience_id, r.title_he, r.body_he, r.url]);
  if (process.env.OFF_ANSWER) (await import('node:fs')).writeFileSync(process.env.OFF_ANSWER, JSON.stringify([all, onAccount(), inboxed, w.tables.workout_deliveries.map(({ id: _i, plan_id: _p, ...r }) => r)]));
});

describe('an Apple Watch, the switch on', () => {
  it('the days still ahead wait for the iPhone, and the answer says that they are only queued', async () => {
    expect(await press('c')).toMatchObject({ status: 200, success: true, queued: true, workouts: 2 });
    expect(queue().map((r) => [r.athlete_id, r.workout_date, r.status])).toEqual([['c', dateOf(4), 'pending'], ['c', dateOf(5), 'pending']]);
    expect(told()).toEqual(['c plan_pushed']);
    // Pressed again: nothing is there twice.
    await press('c'); expect(queue()).toHaveLength(2); expect(onAccount()).toEqual([]);
  });
  it('a day that a race keeps is not counted: the number is what waits for the iPhone', async () => {
    w.tables.weekly_plans.push({ ...w.tables.weekly_plans.find((p) => p.athlete_id === 'c')!, id: 'race', created_at: '2026-12-01T00:00:00Z', parsed_workouts: { manual: true, workouts: [w.workout(4, 'מרוץ')], personalDays: [4] } });
    w.tables.workout_deliveries.push({ id: 'r1', plan_id: 'race', athlete_id: 'c', provider: 'apple', workout_date: dateOf(4), workout_data: {}, status: 'pending', superseded_at: null });
    expect(await press('c')).toMatchObject({ status: 200, queued: true, workouts: 1 });
    expect(queue().filter((r) => r.plan_id !== 'race').map((r) => r.workout_date)).toEqual([dateOf(5)]);
  });
  it('no phone that takes workouts, or one that was taken off: not connected, as before', async () => {
    w.tables.athlete_devices[0].revoked_at = '2026-12-01T00:00:00Z';
    expect(await press('c')).toMatchObject({ status: 409, error: 'garmin-not-connected' }); expect(queue()).toEqual([]);
  });
  it('Garmin wins: whoever has both gets the week there, as before', async () => {
    phoneOf('a'); const r = await press('a');
    expect(r).not.toHaveProperty('queued'); expect(onAccount()).toHaveLength(2); expect(queue()).toEqual([]);
  });
  it('who has one was not read: an error to try again, and nothing is queued', async () => {
    const from = w.client.from.bind(w.client); w.client.from = ((t: string) => { if (t === WATCH_TABLES.devices) throw new Error('down'); return from(t); }) as never;
    expect((await press('c')).status).toBe(500); expect(queue()).toEqual([]);
  });
});

describe('send_approval_gate on', () => {
  beforeEach(() => flags('academy_resend_apple', 'send_approval_gate'));
  it('to more than one: the workouts go at once, nobody is told, and there is ONE question for them all', async () => {
    for (const id of ['a', 'b', 'c']) expect(await press(id, { partOfMany: true })).toMatchObject({ status: 200, messageWaits: true });
    expect([onAccount().length, queue().length, told()]).toEqual([4, 2, []]);
    // "It is on your watch" of the iPhone is left unsaid too.
    expect(queue().every((r) => (r.workout_data as { unsaid?: boolean }).unsaid)).toBe(true);
    await run(1); await run(2);
    expect((await items()).map((i) => i.audience.total)).toEqual([3]);
    expect([got(), told()]).toEqual([[], []]);
    await say((await items())[0], 'approve'); await run(3);
    expect(told()).toEqual(['a plan_pushed', 'b plan_pushed', 'c plan_pushed']);
    expect(got()).toEqual(['a', 'b', 'c']);
  });
  it('stopped: nobody hears', async () => {
    for (const id of ['a', 'c']) await press(id, { partOfMany: true });
    await run(1); await run(2); await say((await items())[0], 'stop'); await run(3);
    expect([got(), told()]).toEqual([[], []]);
  });
  it('to one: told at once; and what is neither true nor false is refused before anything is sent', async () => {
    await press('c'); expect(told()).toEqual(['c plan_pushed']);
    expect((await press('a', { partOfMany: 'yes' })).status).toBe(400); expect(onAccount()).toEqual([]);
  });
});
