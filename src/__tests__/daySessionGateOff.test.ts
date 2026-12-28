// A one-day session with `send_approval_gate` off: the answers, the messages and the rows, whole. This file imports nothing that is new, so it
// runs the same on the commit that is live (33056ea96). The real routes and senders over a database in memory. Made-up people.
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const behind = vi.hoisted(() => [] as unknown[]);
const who = vi.hoisted(() => ({ phone: 'c' }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (p: unknown) => { behind.push(p); } }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'coach', name: 'coach', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false } }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'coach', isStaff: true } }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => true }));
vi.mock('@/lib/watch', async (orig) => ({ ...(await orig<object>()), appleCandidates: async () => new Set(['c', 'd']) }));
vi.mock('@/lib/watch/require-device', () => ({ requireDevice: async () => ({ ok: true, device: { deviceId: 'x', athleteId: who.phone }, supabase: w.client }), deviceAuthError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/stream/unread', () => ({ streamUnreadForAthlete: async () => 0, streamUnreadForAthletes: async () => new Map() }));
vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => null }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));

const session = await import('@/app/api/day-session/route');
const late = await import('@/app/api/day-session/late/route');
const watch = await import('@/app/api/day-session/watch/route');
const { POST: ack } = await import('@/app/api/device/deliveries/ack/route');
const { setPushDryRun } = await import('@/lib/push-dry-run');

const phones: string[] = [];
const send = (method: string, body: object) => new Request('http://x', { method, body: JSON.stringify(body) });
const save = async (dow: number, o: object = {}) => {
  const r = await session.PUT(send('PUT', { date: dateOf(dow), startTime: '06:00', place: 'פארק', quickText: 'x', title: 'חד יומי', steps: w.workout(dow, 'x').steps, nutrition: [], notify: true, publish: true, ...o }));
  const { session: s, ...rest } = await r.json();
  return [r.status, rest, !!s.publishedAt, s.notify, !!w.tables.day_sessions[0].notified_at];
};
const apple = () => w.tables.workout_deliveries.filter((r) => r.provider === 'apple' && !r.superseded_at);
const toWatches = async (dow: number, athleteIds: string[]) => {
  const r = await watch.POST(send('POST', { date: dateOf(dow), athleteIds }));
  const j = await r.json();
  await Promise.all(behind);
  return [r.status, j];
};
const acks = async () => { for (const id of ['c', 'd']) { who.phone = id; await ack(send('POST', { scheduled: apple().filter((x) => x.athlete_id === id).map((x) => x.id) })); } };
/** Everything that was told since the last look: the inbox rows, and the phones. */
const told = () => {
  const rows = w.tables.scheduled_notifications.map((r) => `${r.audience_id} ${r.kind}`).sort();
  w.tables.scheduled_notifications = [];
  return [rows, phones.splice(0).sort()];
};
const READ = { unknown: [], noLength: [], looks: [], ask: false };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  phones.length = 0; behind.length = 0; who.phone = 'c';
  setPushDryRun((d) => { phones.push(d.subscriptionId.replace('d-', '')); return { ok: true }; });
  w = watchWorld({
    schema: {
      athletes: ['gender', 'avatar_url', 'notification_prefs', 'is_test_account', 'last_seen_at', 'notifications_seen_at', 'created_at'],
      scheduled_notifications: ['title_en', 'body_en', 'image_url', 'recur_interval', 'recur_unit', 'next_run_at', 'actor_athlete_id', 'object_id', 'dedup_key', 'survey_id', 'created_by', 'updated_at', 'read_at'],
      push_subscriptions: ['id', 'endpoint', 'p256dh', 'auth', 'athlete_id', 'created_at', 'last_success_at', 'user_agent'],
      day_sessions: ['id', 'start_time', 'place', 'title', 'quick_text', 'steps', 'description', 'quality', 'pack_paces', 'nutrition', 'notify', 'notified_at', 'created_by', 'updated_by', 'created_at', 'updated_at', 'late_minutes', 'late_note', 'late_at'],
      workout_attendance: ['athlete_id', 'week_start_date', 'day_of_week', 'attending'],
      push_deliveries: ['nid', 'athlete_id', 'subscription_id', 'kind', 'title', 'accepted', 'error'],
    },
    unique: { app_settings: [['key']], scheduled_notifications: [['id']] },
  });
  const o = { notification_prefs: { quietHours: { enabled: false } } };
  w.runner('a', o); w.runner('b', o); w.runner('c', { ...o, garmin_auth: null }); w.runner('d', { ...o, garmin_auth: null });
  w.tables.push_subscriptions = w.tables.athletes.map((a) => ({ id: `d-${a.id}`, endpoint: `https://x.test/${a.id}`, p256dh: 'k', auth: 'a', athlete_id: a.id, created_at: '2026-11-30T00:00:00Z', last_success_at: '2026-12-01T09:00:00Z', user_agent: 'ua' }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(() => setPushDryRun(null));

const EACH = ['a day_session', 'b day_session', 'c day_session', 'd day_session'], ALL = ['a', 'b', 'c', 'd'];
it('published and told, then to the watches: told at the save, and each Apple Watch at its ack', async () => {
  expect(await save(5)).toEqual([200, { notified: true, ...READ }, true, true, true]);
  expect(told()).toEqual([EACH, ALL]);
  expect(await save(5, { place: 'אצטדיון' })).toEqual([200, { notified: false, ...READ }, true, true, true]);
  expect(await toWatches(5, ALL)).toEqual([200, { queued: 4, skipped: 0 }]);
  expect(told()).toEqual([['coach day_session_watch'], []]);
  expect(apple().map((r) => Object.keys(r.workout_data as object)).flat()).not.toContain('unsaid');
  await acks();
  expect(told()).toEqual([['c plan_pushed', 'd plan_pushed'], ['c', 'd']]);
  expect(w.tables.app_settings).toEqual([]);
});
it.each([[{ publish: false }], [{ publish: false, notify: false }], [{ notify: false }]])('saved with %j, then to the watches: nobody is told at the save, and each Apple Watch at its ack', async (o) => {
  const [status, rest] = await save(5, o);
  expect([status, rest, told()]).toEqual([200, { notified: false, ...READ }, [[], []]]);
  expect(await toWatches(5, ALL)).toEqual([200, { queued: 4, skipped: 0 }]);
  await acks();
  expect(told()).toEqual([['c plan_pushed', 'coach day_session_watch', 'd plan_pushed'], ['c', 'd']]);
});
it('for tomorrow after 20:00: "sync your watch" to each it reached', async () => {
  vi.setSystemTime(NOW.getTime() + 540 * 60_000);
  await save(4, { publish: false });
  expect(await toWatches(4, ALL)).toEqual([200, { queued: 4, skipped: 0 }]);
  expect(told()[0]).toEqual(['a watch_sync', 'b watch_sync', 'c watch_sync', 'coach day_session_watch', 'd watch_sync']);
});
it('"coach is late": to those who are coming, at once; withdrawn, taken down or deleted: nobody is told', async () => {
  await save(5); told();
  w.tables.workout_attendance = ['a', 'b', 'c'].map((athlete_id) => ({ athlete_id, week_start_date: WEEK, day_of_week: 5, attending: athlete_id !== 'c' }));
  for (const minutes of [10, 20]) {
    const r = await late.POST(send('POST', { date: dateOf(5), minutes })), j = await r.json();
    expect([r.status, Object.keys(j).sort(), j.recipients, j.notified, j.late.minutes]).toEqual([200, ['late', 'notified', 'recipients', 'session'], 2, 2, minutes]);
    expect(told()).toEqual([['a day_session_late', 'b day_session_late'], ['a', 'b']]);
  }
  const r = await late.DELETE(new Request(`http://x?date=${dateOf(5)}`, { method: 'DELETE' })), j = await r.json();
  expect([r.status, Object.keys(j).sort(), j.late]).toEqual([200, ['late', 'session'], null]);
  expect(await save(5, { publish: false })).toEqual([200, { notified: false, ...READ }, false, true, true]);
  const d = await session.DELETE(new Request(`http://x?date=${dateOf(5)}`, { method: 'DELETE' }));
  expect([d.status, await d.json(), told(), w.tables.day_sessions, w.tables.app_settings]).toEqual([200, { deleted: true }, [[], []], [], []]);
});
it('the form’s read has the session alone', async () => {
  await save(5);
  expect(Object.keys(await (await session.GET(new Request(`http://x?date=${dateOf(5)}`))).json()).sort()).toEqual(['session', 'setup']);
  expect(Object.keys(await (await watch.GET(new Request(`http://x?date=${dateOf(5)}`))).json()).sort()).toEqual(['counts', 'noWatch', 'oldCopies', 'runners', 'sentAt']);
});
