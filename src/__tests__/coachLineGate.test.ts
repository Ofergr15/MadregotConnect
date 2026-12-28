// Item 142: the coach's own line in a message that waits for the owner's yes. What the owner reads is what goes, word for word. The real
// route, senders, minute job and approval over a Garmin and a database in memory (as in gateDoors.test.ts); made-up people, nothing leaves here.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
let user: object;
const alerts = vi.hoisted(() => [] as string[]);
const phone = vi.hoisted(() => ({ apple: ['c'], of: 'c' }));
vi.unmock('@/lib/notifications/send-approval-switch');
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn(async () => { alerts.push('staff'); }) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), academyTraineesNotYours: async () => [] }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => true }));
vi.mock('@/lib/watch', async (orig) => ({ ...(await orig<object>()), appleCandidates: async () => new Set(phone.apple) }));
vi.mock('@/lib/watch/require-device', () => ({ requireDevice: async () => ({ ok: true, device: { deviceId: 'd', athleteId: phone.of }, supabase: w.client }), deviceAuthError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/stream/unread', () => ({ streamUnreadForAthlete: async () => 0, streamUnreadForAthletes: async () => new Map() }));
vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => null }));
vi.mock('@/lib/cron/auth', async (orig) => ({ ...(await orig<object>()), cronAuthDenied: () => null }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));

const { POST: route } = await import('@/app/api/garmin/push-workouts/route');
const { notifyAthletes } = await import('@/lib/push');
const { planChangedCopyFor, planWeekCopy } = await import('@/lib/notifications/catalog');
const { planLinesCopy } = await import('@/lib/notifications/plan-lines-copy');
const { claimTold } = await import('@/lib/plan-builder/week-told');
const { setPushDryRun } = await import('@/lib/push-dry-run');
const A = await import('@/lib/notifications/send-approval');
const cron = await import('@/app/api/cron/notifications/route');
const list = await import('@/app/api/admin/send-approvals/route');
const answer = await import('@/app/api/admin/send-approvals/[id]/route');

const MIN = 60_000, COACH = { athleteId: 'coach', name: 'coach', role: 'coach', roles: ['coach'], isStaff: true, isSuperUser: false };
const OWNER = { isSuperUser: true, name: 'the owner', email: SUPER_USER_EMAIL, athleteId: 'owner' };
const phones: string[] = [];
const at = (min: number) => { vi.setSystemTime(NOW.getTime() + min * MIN); A.resetSendApprovalMemo(); };
const run = async (min: number) => { at(min); expect((await cron.GET(new Request('http://x.test/api/cron/notifications') as never)).status).toBe(200); };
const got = () => phones.filter((p) => p !== 'owner').sort();
/** What stands in their inbox: who, what kind, and the words. */
const told = () => w.tables.scheduled_notifications.filter((r) => r.audience_type === 'athlete' && r.audience_id !== 'owner' && r.title_he).map((r) => `${r.audience_id} ${r.kind}`).sort();
type Item = { id: string; version: string; state: string; title: string; text: string; audience: { total: number } };
const items = async (): Promise<Item[]> => { user = OWNER; try { return (await (await list.GET(new Request('http://x.test'))).json()).items; } finally { user = COACH; } };
const say = async (i: Item, a: 'approve' | 'stop') => { user = OWNER; try { expect((await answer.POST(new Request('http://x.test', { method: 'POST', body: JSON.stringify({ answer: a, version: i.version }) }), { params: Promise.resolve({ id: i.id }) })).status).toBe(200); } finally { user = COACH; } };
const flags = (...on: string[]) => { w.tables.feature_enablements = on.map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-01T00:00:00Z' })); A.resetSendApprovalMemo(); };

let plan = '';
const post = async (body: object, mark = (r: Request) => r) => {
  const r = await route(mark(new Request('http://x/api/garmin/push-workouts', { method: 'POST', body: JSON.stringify({ weekStartDate: WEEK, ...body }) })) as never);
  const j = await r.json();
  expect([r.status, j.error]).toEqual([200, undefined]);
  return (j.results as Array<{ athleteId: string; status: string; messageWaits?: boolean; messageLost?: boolean }>).map((x) => `${x.athleteId} ${x.status}${x.messageWaits ? ' waits' : ''}${x.messageLost ? ' lost' : ''}`).sort();
};
const week = (athleteIds: string[], o: object = {}, name = 'טמפו') => post({ planId: plan, wholeWeek: true, notifyLines: {}, batches: [{ workouts: [w.workout(5, name)], athleteIds }], ...o });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  phones.length = 0; alerts.length = 0; phone.apple = ['c']; phone.of = 'c'; user = COACH;
  setPushDryRun((d) => { phones.push(d.subscriptionId.replace('d-', '')); return { ok: true }; });
  w = watchWorld({
    schema: {
      athletes: ['gender', 'avatar_url', 'notification_prefs', 'is_test_account', 'last_seen_at', 'notifications_seen_at', 'created_at'],
      scheduled_notifications: ['title_en', 'body_en', 'image_url', 'recur_interval', 'recur_unit', 'next_run_at', 'actor_athlete_id', 'object_id', 'dedup_key', 'survey_id', 'created_by', 'updated_at', 'read_at'],
      push_subscriptions: ['id', 'endpoint', 'p256dh', 'auth', 'athlete_id', 'created_at', 'last_success_at', 'user_agent'],
      athlete_follows: ['follower_id', 'followee_id'], athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id'],
      push_deliveries: ['nid', 'athlete_id', 'subscription_id', 'kind', 'title', 'accepted', 'error'],
    },
    unique: { app_settings: [['key']], scheduled_notifications: [['id']] },
  });
  const o = { notification_prefs: { quietHours: { enabled: false } } };
  w.runner('a', o); w.runner('b', { ...o, is_academy: true }); w.runner('c', { ...o, garmin_auth: null });
  w.runner('owner', { ...o, role: 'admin', email: SUPER_USER_EMAIL, garmin_auth: null, group_id: null });
  w.tables.push_subscriptions = w.tables.athletes.map((a) => ({ id: `d-${a.id}`, endpoint: `https://x.test/${a.id}`, p256dh: 'k', auth: 'a', athlete_id: a.id, created_at: '2026-11-30T00:00:00Z', last_success_at: '2026-12-01T09:00:00Z', user_agent: 'ua' }));
  plan = w.plan(null, [5], 'טמפו');
  flags('send_approval_gate');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(() => setPushDryRun(null));

/** What each reads in their inbox. */
const read = (...kinds: string[]) => Object.fromEntries(w.tables.scheduled_notifications.filter((r) => r.audience_type === 'athlete' && r.audience_id !== 'owner' && kinds.includes(String(r.kind))).map((r) => [r.audience_id, `${r.title_he} | ${r.body_he}`]));
const BRIDGE = 'נפגשים ליד הגשר, 06:00 בדיוק!', PARK = 'נפגשים בפארק';
const line = (text: string, o: object = {}) => ({ wholeWeek: false, notifyLines: { '5:1': text }, ...o });
const open = async () => (await items()).filter((i) => i.state === 'waiting');
const three = ['a', 'b', 'c'];

/** The same on the commit before this one: nothing here may differ. */
describe('the switch off: the line goes at once, in the words of the watch message', () => {
  beforeEach(() => flags());
  it('to many, and to one', async () => {
    expect(await week(three, line(BRIDGE))).toEqual(['a success', 'b success', 'c success']);
    const words = `⌚ אימון יום שישי נשלח לשעון | ${BRIDGE}`;
    expect(read('plan_pushed')).toEqual({ a: words, b: words, c: words });
    await run(1); expect([got(), await items()]).toEqual([three, []]);
  });
  it('sent again: the update words around it', async () => {
    await week(['a', 'b'], line(BRIDGE)); w.tables.scheduled_notifications = [];
    await week(['a', 'b'], line(PARK, { resend: true }), 'אחר');
    expect(read('plan_pushed').a).toContain(PARK); expect(read('plan_pushed').a).toContain('עודכן');
  });
  it('no line, and nobody is told', async () => {
    await week(['a', 'b'], { wholeWeek: false }); expect(read('plan_pushed').a).toContain('טמפו');
    w.tables.scheduled_notifications = [];
    await week(['a', 'b'], line(BRIDGE, { notifyAthletes: false }), 'אחר'); expect(told()).toEqual([]);
  });
});
it('the switch on, one person alone: at once, with the line, as before', async () => {
  await week(['a'], line(BRIDGE));
  expect(read('plan_pushed')).toEqual({ a: `⌚ אימון יום שישי נשלח לשעון | ${BRIDGE}` });
  await run(1); expect(await items()).toEqual([]);
});

describe('the switch on: the owner reads the coach\'s line, and that is what goes', () => {
  const UP = 'יש תוכנית חדשה לשבוע', WEEK_OF = 'השבוע שמתחיל ב-20.12';
  it('word for word and in quotes, for how many; nothing before the yes, and exactly this after it', async () => {
    expect(await week(three, line(`  ${BRIDGE} `))).toEqual(three.map((x) => `${x} success waits`));
    await run(1);
    const [i, ...more] = await open();
    expect(more).toEqual([]);
    expect(i).toMatchObject({ title: UP, audience: { total: 3 }, text: `${WEEK_OF} · שישי: ״${BRIDGE}״` });
    expect([got(), told()]).toEqual([[], []]);
    at(3); await say(i, 'approve'); await run(4); await run(5);
    const words = `${i.title} | ${i.text}`;
    expect(read('plan_published', 'plan_pushed')).toEqual({ a: words, b: words, c: words });
    expect(got()).toEqual(three);
  });
  it('is cut to 80 characters as today, and no line of a week of them is cut away', async () => {
    const long = 'מ'.repeat(200), days = [3, 4, 5, 6];
    await week(['a', 'b'], { wholeWeek: false, batches: [{ workouts: days.map((d) => w.workout(d, `אימון ${d}`)), athleteIds: ['a', 'b'] }], notifyLines: Object.fromEntries(days.map((d) => [`${d}:1`, `${d}${long}`])) });
    await run(1);
    const [i, ...more] = await open();
    expect(more).toEqual([]);
    for (const d of days) expect(i.text).toContain(`״${d}${'מ'.repeat(79)}״`);
    at(3); await say(i, 'approve'); await run(4);
    expect(read('plan_published').a).toBe(`${i.title} | ${i.text}`);
  });
  it('a line changed later: what was asked stays as it was, and the new line is a question of its own', async () => {
    await week(three, line(BRIDGE)); await run(1);
    const [first] = await open();
    at(2); await week(three, line(PARK, { resend: true }), 'אחר'); await run(3);
    const now = await open();
    expect(now.map((i) => [i.id === first.id, i.text.includes(BRIDGE), i.text.includes(PARK), i.audience.total]).sort()).toEqual([[false, false, true, 3], [true, true, false, 3]]);
    expect(now.find((i) => i.id === first.id)).toMatchObject({ text: first.text, version: first.version });
    at(4); await say(first, 'approve'); await run(5);
    expect(read('plan_published').a).toBe(`${first.title} | ${first.text}`);
    expect(got()).toEqual(three);
  });
  it('changed within the same minute, before the first was on the list: still two questions', async () => {
    await week(three, line(BRIDGE)); at(0.5); await week(three, line(PARK, { resend: true }), 'אחר'); await run(3);
    expect((await open()).map((i) => [i.text.includes(BRIDGE), i.text.includes(PARK)]).sort()).toEqual([[false, true], [true, false]]);
  });
  it('people with other days have other lines: a question for each, with its own people; whoever has none gets the fixed words', async () => {
    await week(three, { wholeWeek: false, notifyLines: { '4:1': PARK, '5:1': BRIDGE }, batches: [
      { workouts: [w.workout(4, 'קל')], athleteIds: ['a'] }, { workouts: [w.workout(5, 'טמפו')], athleteIds: ['b'] }, { workouts: [w.workout(6, 'ארוך')], athleteIds: ['c'] }] });
    await run(1);
    expect((await open()).map((i) => [i.text, i.audience.total]).sort()).toEqual([[WEEK_OF, 1], [`${WEEK_OF} · חמישי: ״${PARK}״`, 1], [`${WEEK_OF} · שישי: ״${BRIDGE}״`, 1]].sort());
    at(3); await say((await open()).find((i) => i.text.includes(PARK))!, 'approve'); await run(4);
    expect(got()).toEqual(['a']);
  });
  it('one person in two parts of a send: both lines, in one message', async () => {
    await week(three, { wholeWeek: false, notifyLines: { '4:1': PARK, '5:1': BRIDGE }, batches: [
      { workouts: [w.workout(5, 'טמפו')], athleteIds: ['a', 'b'] }, { workouts: [w.workout(4, 'קל')], athleteIds: ['a', 'b'] }] });
    await run(1);
    expect((await open()).map((i) => [i.text, i.audience.total])).toEqual([[`${WEEK_OF} · חמישי: ״${PARK}״ · שישי: ״${BRIDGE}״`, 2]]);
  });
  it('the week is asked about already: the line is still asked; the same line sent twice is asked once', async () => {
    await notifyAthletes(three.map((athleteId) => ({ athleteId, kind: 'plan_published', url: '/dashboard', about: WEEK, copy: () => ({ title: 'התוכנית פורסמה', body: 'x' }) })) as never);
    expect(await week(three, line(BRIDGE))).toEqual(three.map((x) => `${x} success waits`));
    await run(3); at(4);
    expect(await week(three, line(BRIDGE))).toEqual(three.map((x) => `${x} success waits`));
    await run(7);
    expect((await open()).filter((i) => i.text.includes(BRIDGE)).map((i) => i.audience.total)).toEqual([3]);
  });
  it('two questions approved in the same minute: who read the fixed words did not get the line, and is asked about it later', async () => {
    await week(three, { wholeWeek: false }); await week(['a', 'b'], line(BRIDGE, { resend: true }), 'אחר'); await run(1);
    const both = await open();
    expect(both).toHaveLength(2);
    at(3); for (const i of both) await say(i, 'approve');
    await run(4);
    // Nothing of it on the watch any more, so it is no update.
    w.tables.workout_deliveries.length = 0; w.tables.scheduled_notifications.forEach((r) => { if (r.audience_id === 'c') expect(String(r.body_he)).not.toContain(BRIDGE); });
    at(8); expect(await week(['c', 'owner'], line(BRIDGE))).toContain('c success waits');
    await run(9);
    expect((await open()).map((i) => i.text.includes(BRIDGE))).toEqual([true]);
  });
  it('a send that goes on after it was cut: no line of a day that is over', async () => {
    const both = { wholeWeek: true, notifyLines: { '1:1': PARK, '5:1': BRIDGE }, batches: [{ workouts: [w.workout(1, 'קל'), w.workout(5, 'טמפו')], athleteIds: three }] };
    await week(three, both);
    const { WATCH_RESULTS_KEY } = await import('@/lib/week-setup/watch-results');
    const row = w.tables.app_settings.find((r) => r.key === WATCH_RESULTS_KEY)!, store = JSON.parse(row.value);
    Object.assign(store[WEEK].runners.c, { ok: false, waiting: true }); row.value = JSON.stringify(store);
    w.tables.app_settings = w.tables.app_settings.filter((r) => !String(r.key).startsWith('send_approval'));
    at(5); await week(three, both); await run(7);
    const all = await open();
    expect(all.reduce((n, i) => n + i.audience.total, 0)).toBe(3);
    for (const i of all) { expect(i.text).toContain(BRIDGE); expect(i.text).not.toContain(PARK); }
  });
  it('an emoji at the limit goes in full or not at all', async () => {
    const { cutLine } = await import('@/lib/notifications/watch-push-copy');
    expect(cutLine(`${'x'.repeat(79)}🏃`)).toBe('x'.repeat(79));
    expect(cutLine(` ${'x'.repeat(78)}🏃 more`)).toBe(`${'x'.repeat(78)}🏃`);
    expect(cutLine(`${'x'.repeat(76)}👩‍👧 y`)).toBe('x'.repeat(76));
    await week(['a', 'b'], line(`${'x'.repeat(79)}🏃`)); await run(1);
    expect((await open())[0].text).toContain(`״${'x'.repeat(79)}״`);
  });
  it.each([['told of the week already', async () => { await claimTold(w.client, WEEK, 'club', three, 'publish'); }], ['not told yet', async () => {}]])('saturday_plan_push on, %s: asked with the line, and recorded once it is out', async (_n, before) => {
    flags('send_approval_gate', 'saturday_plan_push'); await before();
    await week(three, line(BRIDGE)); await run(1);
    expect((await open()).map((i) => [i.text.includes(BRIDGE), i.audience.total])).toEqual([[true, 3]]);
    const recorded = () => w.tables.scheduled_notifications.filter((r) => r.kind === 'plan_told').map((r) => r.audience_id).sort();
    if (_n === 'not told yet') expect(recorded()).toEqual([]);
    at(3); await say((await open())[0], 'approve'); await run(4);
    expect([got(), recorded()]).toEqual([three, three]);
  });
  it('the owner says no: nobody gets it', async () => {
    await week(three, line(BRIDGE)); await run(1); await say((await open())[0], 'stop'); await run(3); await run(5);
    expect([got(), told()]).toEqual([[], []]);
  });
  it('no line: today\'s fixed words, one question', async () => {
    await week(three, { wholeWeek: false }); await run(1);
    expect((await open()).map((i) => [i.title, i.text, i.audience.total])).toEqual([[UP, WEEK_OF, 3]]);
  });
});
it.each(['he', 'en'])('without a line the words are the catalog\'s own (%s)', (l) => {
  expect(planLinesCopy(l, { week: WEEK, changed: false, lines: [] })).toEqual(planWeekCopy(l, { audience: 'pack', week: WEEK, message: null, prepWeek: null, workouts: [] }));
  expect(planLinesCopy(l, { week: WEEK, changed: true, lines: [] })).toEqual(planChangedCopyFor(l, { week: WEEK, body: null }));
  expect(planLinesCopy(l, { week: WEEK, changed: false, lines: [{ day: 3, text: PARK }] }).body).toContain(PARK);
});
