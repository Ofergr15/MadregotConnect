// Item 142 at the doors that put workouts on watches: with the switch on, the workouts go at once and the people are told in ONE message, which
// waits for the owner's yes. The real senders, transport, minute job and approval over a Garmin and a database in memory; the phones are
// lib/push-dry-run. Made-up people, nothing leaves here.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { FakeGarminClient, NOW, WEEK, dateOf, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
let user: object;
const alerts = vi.hoisted(() => [] as string[]);
/** What a route goes on with after its answer. */
const behind = vi.hoisted(() => [] as unknown[]);
const phone = vi.hoisted(() => ({ apple: ['c'], of: 'c' }));
vi.unmock('@/lib/notifications/send-approval-switch');
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn(async () => { alerts.push('staff'); }) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (p: unknown) => { behind.push(p); } }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), academyTraineesNotYours: async () => [] }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'coach', isStaff: true } }) }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => true }));
vi.mock('@/lib/watch', async (orig) => ({ ...(await orig<object>()), appleCandidates: async () => new Set(phone.apple) }));
vi.mock('@/lib/watch/require-device', () => ({ requireDevice: async () => ({ ok: true, device: { deviceId: 'd', athleteId: phone.of }, supabase: w.client }), deviceAuthError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/stream/unread', () => ({ streamUnreadForAthlete: async () => 0, streamUnreadForAthletes: async () => new Map() }));
vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => null }));
vi.mock('@/lib/cron/auth', async (orig) => ({ ...(await orig<object>()), cronAuthDenied: () => null }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));

const { POST: route } = await import('@/app/api/garmin/push-workouts/route');
const { POST: ack } = await import('@/app/api/device/deliveries/ack/route');
const { markPackSend } = await import('@/lib/garmin/pack-send');
const { packSendKey } = await import('@/lib/watch/pack-row');
const { startDaySessionSend } = await import('@/lib/day-session/watch');
const dayRoute = await import('@/app/api/day-session/route');
const dayLate = await import('@/app/api/day-session/late/route');
const dayWatch = await import('@/app/api/day-session/watch/route');
const { sendDaySessionPush } = await import('@/lib/day-session/server');
const { notifyAthletes } = await import('@/lib/push');
const { claimTold, toldOfWeek } = await import('@/lib/plan-builder/week-told');
const { WATCH_RESULTS_KEY } = await import('@/lib/week-setup/watch-results');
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
const pack = (athleteIds: string[]) => post({ workouts: [(({ workoutKey: _k, ...x }) => x)(w.workout(5, 'גבעות'))], athleteIds }, (r) => markPackSend(r, packSendKey('lib', dateOf(5))));
const session = (dow: number) => ({ date: dateOf(dow), title: 'חד יומי', steps: w.workout(dow, 'x').steps, startTime: '06:00', place: 'פארק', nutrition: [] }) as never;
const day = async (ids: string[], dow = 5) => { await (await startDaySessionSend(session(dow), ids, null)).work; };
/** 21:00 in Israel: a session for tomorrow (Thursday) has missed the evening reminder. */
const LATE = 540;
const apple = () => w.tables.workout_deliveries.filter((r) => r.provider === 'apple' && !r.superseded_at);
const confirm = () => ack(new Request('http://x/api/device/deliveries/ack', { method: 'POST', body: JSON.stringify({ scheduled: apple().map((r) => r.id) }) }));
const all = (tail = '') => ['a', 'b', 'c'].map((x) => `${x} success${tail}`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  phones.length = 0; alerts.length = 0; behind.length = 0; phone.apple = ['c']; phone.of = 'c'; user = COACH;
  setPushDryRun((d) => { phones.push(d.subscriptionId.replace('d-', '')); return { ok: true }; });
  w = watchWorld({
    schema: {
      athletes: ['gender', 'avatar_url', 'notification_prefs', 'is_test_account', 'last_seen_at', 'notifications_seen_at', 'created_at'],
      scheduled_notifications: ['title_en', 'body_en', 'image_url', 'recur_interval', 'recur_unit', 'next_run_at', 'actor_athlete_id', 'object_id', 'dedup_key', 'survey_id', 'created_by', 'updated_at', 'read_at'],
      push_subscriptions: ['id', 'endpoint', 'p256dh', 'auth', 'athlete_id', 'created_at', 'last_success_at', 'user_agent'],
      athlete_follows: ['follower_id', 'followee_id'], athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id'],
      day_sessions: ['id', 'start_time', 'place', 'title', 'quick_text', 'steps', 'description', 'quality', 'pack_paces', 'nutrition', 'notify', 'notified_at', 'created_by', 'updated_by', 'created_at', 'updated_at', 'late_minutes', 'late_note', 'late_at'],
      workout_attendance: ['athlete_id', 'week_start_date', 'day_of_week', 'attending'],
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

/** The same on the commit before this one. */
describe('the switch off: as before', () => {
  beforeEach(() => flags());
  it.each([['a library workout to a pack', () => pack(['a', 'b', 'c'])], ['the week', () => week(['a', 'b', 'c'])], ['the week setup', () => week(['a', 'b', 'c'], { notifyLines: undefined })], ['days sent again', () => week(['a', 'b', 'c'], { wholeWeek: false, resend: true })]])('%s: each hears of the watch at once, on an Apple Watch twice, and nobody is asked', async (_n, go) => {
    expect(await go()).toEqual(all());
    expect(told()).toEqual(['a plan_pushed', 'b plan_pushed', 'c plan_pushed']);
    expect(apple()[0].workout_data).not.toHaveProperty('unsaid');
    await confirm(); await run(1);
    expect([got(), await items()]).toEqual([['a', 'b', 'c', 'c'], []]);
  });
  it('a one-day session: the Apple ack speaks; a send that says nothing says nothing', async () => {
    await day(['a', 'c']); expect(told()).toEqual([]);
    await confirm(); expect(told()).toEqual(['c plan_pushed']);
    await week(['a', 'b'], { notifyAthletes: false }); expect(told()).toEqual(['c plan_pushed']);
  });
});

describe('a one-day session for tomorrow, sent after 20:00: "sync your watch"', () => {
  it('the switch off: to each it reached, as before', async () => {
    flags(); at(LATE); await day(['a', 'b'], 4);
    expect(told()).toEqual(['a watch_sync', 'b watch_sync']);
  });
  it.each([['on', () => {}], ['not read', () => { w.client.from = ((from) => (t: string) => { if (t === 'feature_enablements') throw new Error('down'); return from(t); })(w.client.from.bind(w.client)); }]])('the switch %s: not to more than one', async (_n, set) => {
    at(LATE); set(); await day(['a', 'b'], 4);
    expect(onAccount()).toHaveLength(2);
    expect([told(), got()]).toEqual([[], []]);
  });
  it('the switch on, one runner: as before', async () => {
    at(LATE); await day(['a'], 4);
    expect(told()).toEqual(['a watch_sync']);
  });
  it.each([['Garmin alone', ['a', 'b'], 2], ['Apple and Garmin', ['a', 'b', 'c'], 3]])('%s, kept out of the feed: the answer says that it waits, and there is one question', async (_n, ids, people) => {
    at(LATE);
    w.tables.day_sessions.push({ id: 's4', session_date: dateOf(4), created_at: new Date().toISOString(), published_at: null });
    const s = { ...(session(4) as object), notify: true, notifiedAt: null } as never, { asked, work } = await startDaySessionSend(s, ids, null);
    expect(await asked).toEqual({ waits: true, lost: false }); await work;
    await run(LATE + 1); await run(LATE + 2); await run(LATE + 5);
    expect([(await items()).map((i) => i.audience.total), told(), got()]).toEqual([[people], [], []]);
    await say((await items())[0], 'approve'); await run(LATE + 6);
    expect(got()).toEqual(ids);
  });
  it('two Apple runners: the session on both watches, a silent ack, one question, and nothing said before the yes', async () => {
    w.runner('d', { garmin_auth: null, notification_prefs: { quietHours: { enabled: false } } });
    w.tables.push_subscriptions.push({ ...w.tables.push_subscriptions[0], id: 'd-d', endpoint: 'https://x.test/d', athlete_id: 'd' });
    phone.apple = ['c', 'd'];
    at(LATE); await sendDaySessionPush(session(4), ['c', 'd']); await day(['c', 'd'], 4);
    expect(apple().map((r) => r.athlete_id).sort()).toEqual(['c', 'd']);
    for (const who of ['c', 'd']) {
      phone.of = who;
      await ack(new Request('http://x/api/device/deliveries/ack', { method: 'POST', body: JSON.stringify({ scheduled: apple().filter((r) => r.athlete_id === who).map((r) => r.id) }) }));
    }
    expect(apple().map((r) => r.status)).toEqual(['success', 'success']);
    await run(LATE + 1); await run(LATE + 2);
    const [i, ...more] = await items();
    expect([more, got(), told()]).toEqual([[], [], []]);
    expect(i).toMatchObject({ state: 'waiting', audience: { total: 2 } });
    at(LATE + 3); await say(i, 'approve'); await run(LATE + 4); await run(LATE + 5);
    expect([got(), told()]).toEqual([['c', 'd'], ['c day_session', 'd day_session']]);
  });
});

describe('a library workout to a pack', () => {
  it('is on the watches at once; one question with its words and how many; said once after the yes, and not at the ack', async () => {
    expect(await pack(['a', 'b', 'c'])).toEqual(all(' waits'));
    expect(onAccount()).toHaveLength(2); expect(apple()).toHaveLength(1);
    await confirm(); await run(1);
    expect([got(), told()]).toEqual([[], []]);
    const [i, ...more] = await items();
    expect(more).toEqual([]);
    expect(i).toMatchObject({ state: 'waiting', audience: { total: 3 } });
    expect(`${i.title} ${i.text}`).toContain('גבעות');
    at(3); await say(i, 'approve'); await run(4); await run(5);
    expect([got(), told()]).toEqual([['a', 'b', 'c'], ['a plan_pushed', 'b plan_pushed', 'c plan_pushed']]);
  });
  it.each(['stop', null] as const)('answer %s: nobody is told', async (a) => {
    await pack(['a', 'b', 'c']); await run(1);
    if (a) await say((await items())[0], a);
    for (const m of [2, 40, 61, 70, 200]) await run(m);
    expect([got(), told()]).toEqual([[], []]);
  });
  it('to one runner: as before, with no question; whoever the send did not reach is not in it', async () => {
    expect(await pack(['a'])).toEqual(['a success']);
    expect([told(), await items()]).toEqual([['a plan_pushed'], []]);
    w.tables.athletes.find((x) => x.id === 'b')!.garmin_auth = null;
    await pack(['b', 'c', 'a']); await run(1);
    expect((await items()).map((i) => i.audience.total)).toEqual([2]);
  });
});

describe('a one-day session', () => {
  it('to many: the Apple ack is silent; to one: it speaks', async () => {
    await day(['a', 'c']); await confirm(); await run(1);
    expect([told(), await items(), apple().length]).toEqual([[], [], 1]);
    await day(['c']); await confirm();
    expect(told()).toEqual(['c plan_pushed']);
  });
});

/** The coach saves the session with "tell them", then sends it to the watches: both through the real routes. */
describe('a one-day session to two Apple watches, through the routes', () => {
  const save = async (o: object = {}) => {
    const r = await dayRoute.PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ date: dateOf(5), startTime: '06:00', place: 'פארק', quickText: 'x', title: 'חד יומי', steps: w.workout(5, 'x').steps, nutrition: [], notify: true, publish: true, ...o }) }));
    expect(r.status).toBe(200);
    return r.json();
  };
  const toWatches = async () => {
    const r = await dayWatch.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ date: dateOf(5), athleteIds: ['c', 'd'] }) }));
    const j = await r.json();
    await Promise.all(behind);
    for (const who of ['c', 'd']) {
      phone.of = who;
      await ack(new Request('http://x', { method: 'POST', body: JSON.stringify({ scheduled: apple().filter((x) => x.athlete_id === who).map((x) => x.id) }) }));
    }
    return [r.status, j];
  };
  /** Without the line to the coach who sent it, about their own send. */
  const runners = () => told().filter((x) => !x.startsWith('coach '));
  beforeEach(() => {
    w.runner('d', { garmin_auth: null, notification_prefs: { quietHours: { enabled: false } } });
    w.tables.push_subscriptions.push({ ...w.tables.push_subscriptions[0], id: 'd-d', endpoint: 'https://x.test/d', athlete_id: 'd' });
    phone.apple = ['c', 'd'];
    w.tables.athletes.forEach((x) => { if (x.id === 'a' || x.id === 'b' || x.id === 'owner') x.coach_id = 'other'; });
  });
  it('the gate on: on both watches at once, one question, and nobody is told before the yes', async () => {
    await save(); await toWatches();
    expect(apple().map((r) => r.status)).toEqual(['success', 'success']);
    expect([runners(), got()]).toEqual([[], []]);
    await run(1); await run(2);
    const [i, ...more] = await items();
    expect([more, runners(), got()]).toEqual([[], [], []]);
    expect(i).toMatchObject({ state: 'waiting', audience: { total: 2 } });
    at(3); await say(i, 'approve'); await run(4); await run(5);
    expect([got(), runners()]).toEqual([['c', 'd'], ['c day_session', 'd day_session']]);
  });
  const field = (j: Record<string, unknown>) => [j.notified, j.messageApproval, j.messageWaits, j.messageLost];
  const read = async () => (await dayRoute.GET(new Request(`http://x?date=${dateOf(5)}`))).json();
  const tracked = async () => (await dayWatch.GET(new Request(`http://x?date=${dateOf(5)}`))).json();
  it('the gate on: the read, the save and the send say that the message waits, until it went', async () => {
    expect([field(await read()), (await tracked()).messageApproval]).toEqual([[undefined, 'needed', undefined, undefined], 'needed']);
    expect(field(await save())).toEqual([false, 'needed', true, undefined]);
    expect(field(await read())).toEqual([undefined, 'needed', true, undefined]);
    expect(await toWatches()).toEqual([200, { queued: 2, skipped: 0, messageWaits: true }]);
    await run(1); await run(2); at(3); await say((await items())[0], 'approve'); await run(4); await run(5);
    expect(field(await read())).toEqual([undefined, 'needed', undefined, undefined]);
    expect(await toWatches()).toEqual([200, { queued: 2, skipped: 0 }]);
    expect(await items()).toHaveLength(1);
  });
  it('the gate off: no new field anywhere', async () => {
    flags();
    expect(field(await read())).toEqual([undefined, undefined, undefined, undefined]);
    expect(field(await save())).toEqual([true, undefined, undefined, undefined]);
    expect(Object.keys(await read()).sort()).toEqual(['session', 'setup']);
    expect(await tracked()).not.toHaveProperty('messageApproval');
    expect(await toWatches()).toEqual([200, { queued: 2, skipped: 0 }]);
  });
  const breaks = (how: 'body' | 'switch') => {
    const from = w.client.from.bind(w.client);
    w.client.from = (t: string) => {
      if (how === 'switch' && t === 'feature_enablements') throw new Error('down');
      const q = from(t), insert = q.insert?.bind(q);
      if (how === 'body' && t === 'app_settings') q.insert = (r: { key?: string }) => (String(r.key).startsWith(A.BODY_PREFIX) ? Promise.resolve({ error: { code: '57014' } }) : insert(r));
      return q;
    };
    return () => { w.client.from = from; };
  };
  it('the question cannot be written: lost, not "notified", and publishing again asks', async () => {
    const mend = breaks('body');
    expect(field(await save())).toEqual([false, 'needed', undefined, true]);
    expect(w.tables.day_sessions[0].notified_at).toBeNull();
    mend(); at(1);
    expect(field(await save())).toEqual([false, 'needed', true, undefined]);
    await run(2); await run(3);
    expect([(await items()).map((i) => i.audience.total), runners(), got()]).toEqual([[2], [], []]);
  });
  it('the switch is not read: nothing is promised and nobody is told', async () => {
    breaks('switch');
    expect(field(await save())).toEqual([false, 'unread', true, undefined]);
    expect([runners(), got()]).toEqual([[], []]);
  });
  it('one person alone sees it: told at once', async () => {
    w.tables.athletes.find((x) => x.id === 'd')!.coach_id = 'other';
    expect(field(await save())).toEqual([true, 'needed', undefined, undefined]);
    await run(1);
    expect([got(), runners(), await items()]).toEqual([['c'], ['c day_session'], []]);
  });

  describe('the session is gone before the answer', () => {
    const remove = async (dow = 5) => (await dayRoute.DELETE(new Request(`http://x?date=${dateOf(dow)}`, { method: 'DELETE' }))).status;
    const states = () => w.tables.app_settings.filter((r) => String(r.key).startsWith(A.HELD_PREFIX)).map((r) => JSON.parse(String(r.value)).state).sort();
    /** The approvals cannot be read or written for a moment: whatever is called off then is not. */
    const deaf = async <T,>(go: () => Promise<T>): Promise<T> => {
      const from = w.client.from; w.client.from = ((t: string) => { if (t === 'app_settings') throw new Error('down'); return from.call(w.client, t); }) as never;
      try { return await go(); } finally { w.client.from = from; }
    };
    const kinds: Array<[string, () => Promise<unknown>]> = [['its own message', () => save()], ['the message of a send to the watches', async () => { await save({ publish: false }); await toWatches(); }]];
    describe.each(kinds)('%s', (_k, go) => {
      it.each([['waits', false], ['was approved', true]])('deleted while it %s: called off, and nobody is told', async (_n, yes) => {
        await go(); await run(1); await run(2); const [i] = await items(); at(3); if (yes) await say(i, 'approve');
        expect([await remove(), states()]).toEqual([200, ['changed']]);
        await run(4); await run(5);
        expect([await items(), runners(), got()]).toEqual([[], [], []]);
      });
      it('deleted, and it could not be called off: deleted all the same, and not sent after a yes', async () => {
        await go(); await run(1); await run(2); const [i] = await items(); at(3);
        expect([await deaf(remove), w.tables.day_sessions, states()]).toEqual([200, [], ['waiting']]);
        await say(i, 'approve'); await run(4); await run(5);
        expect([states(), runners(), got()]).toEqual([['changed'], [], []]);
      });
      it('the session cannot be read when it is about to go: it waits for the next minute, and goes then', async () => {
        await go(); await run(1); await run(2); at(3); await say((await items())[0], 'approve');
        const from = w.client.from; w.client.from = ((t: string) => { if (t === 'day_sessions') throw new Error('down'); return from.call(w.client, t); }) as never;
        await run(4); expect([got(), states()]).toEqual([[], ['approved']]);
        w.client.from = from; await run(5); expect(got()).toEqual(['c', 'd']);
      });
    });
    it('another day’s session, published in the same minute, is a question of its own and stands', async () => {
      await save(); await save({ date: dateOf(6) }); expect(await remove()).toBe(200);
      await run(1); await run(2); const all = await items(); expect(all).toHaveLength(1);
      at(3); await say(all[0], 'approve'); await run(4); expect(got()).toEqual(['c', 'd']);
    });
    it('taken down: called off; published again: asked anew, and told once', async () => {
      await save(); await run(1); await run(2);
      const down = await save({ publish: false }); expect([down.session.notifiedAt, states()]).toEqual([null, ['changed']]);
      at(10); expect(field(await save())).toEqual([false, 'needed', true, undefined]);
      await run(11); await run(12); await say((await items())[0], 'approve'); await run(13); await run(14);
      expect([got(), runners()]).toEqual([['c', 'd'], ['c day_session', 'd day_session']]);
    });
    it('it went already: the session is deleted as before', async () => {
      await save(); await run(1); await run(2); await say((await items())[0], 'approve'); await run(3);
      expect([await remove(), states(), got()]).toEqual([200, ['sent'], ['c', 'd']]);
    });
  });

  describe('the "coach is late" notice', () => {
    const url = (dow = 5) => `http://x?date=${dateOf(dow)}`;
    const post = async (minutes = 10) => { const r = await dayLate.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ date: dateOf(5), minutes }) })); expect(r.status).toBe(200); return r.json(); };
    const withdraw = async () => (await dayLate.DELETE(new Request(url(), { method: 'DELETE' }))).status;
    const remove = async () => (await dayRoute.DELETE(new Request(url(), { method: 'DELETE' }))).status;
    const states = () => w.tables.app_settings.filter((r) => String(r.key).startsWith(A.HELD_PREFIX)).map((r) => JSON.parse(String(r.value))).map((h) => `${h.kind} ${h.state}`).sort();
    const deaf = async <T,>(go: () => Promise<T>): Promise<T> => {
      const from = w.client.from; w.client.from = ((t: string) => { if (t === 'app_settings') throw new Error('down'); return from.call(w.client, t); }) as never;
      try { return await go(); } finally { w.client.from = from; }
    };
    const open = async () => (await items()).filter((i) => i.state === 'waiting');
    const marked = () => w.tables.day_sessions[0].notified_at;
    /** Which of the two questions is about the notice: its words have the minutes. */
    const answerLate = async (a: 'approve' | 'stop') => say((await open()).find((i) => (i.title + i.text).includes('10'))!, a);
    beforeEach(() => { w.tables.workout_attendance = ['c', 'd'].map((athlete_id) => ({ athlete_id, week_start_date: WEEK, day_of_week: 5, attending: true })); });

    it('the gate off: told at once, and nothing is kept', async () => {
      flags(); await save(); phones.length = 0;
      expect(await post()).toMatchObject({ recipients: 2, notified: 2 }); expect([got(), await withdraw(), states()]).toEqual([['c', 'd'], 200, []]);
    });
    it.each([['on', true], ['off', false]])('the gate %s: the answer says that it waits only when it does', async (_n, on) => {
      if (!on) flags(); await save(); const j = await post();
      expect([j.messageWaits, j.messageLost, j.notified, j.recipients]).toEqual([on || undefined, undefined, on ? 0 : 2, 2]);
    });
    it('it could not be kept: the answer says that it does not go', async () => {
      await save(); const from = w.client.from; w.client.from = ((t: string) => { const q = from.call(w.client, t) as Record<string, unknown>; if (t === 'app_settings') q.insert = () => { throw new Error('down'); }; return q; }) as never;
      const j = await post(); w.client.from = from; expect([j.messageWaits, j.messageLost, j.notified]).toEqual([undefined, true, 0]);
    });
    const draft = async () => { await save({ publish: false }); return dayLate.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ date: dateOf(5), minutes: 10 }) })); };
    it.each(['on', 'not read'])('the session is not published, the gate %s: refused, nothing is stored and nobody is asked', async (how) => {
      const from = w.client.from; if (how === 'not read') w.client.from = ((t: string) => { if (t === 'feature_enablements') throw new Error('down'); return from.call(w.client, t); }) as never;
      const r = await draft(); w.client.from = from; expect([r.status, await r.json()]).toEqual([409, { error: 'the session is not published', code: 'not_published' }]);
      await run(1); await run(2); expect([states(), await items(), got(), w.tables.day_sessions[0].late_minutes ?? null]).toEqual([[], [], [], null]);
    });
    it('the session is not published, the gate off: as before', async () => {
      flags(); const r = await draft(); expect([r.status, (await r.json()).notified, got(), states()]).toEqual([200, 2, ['c', 'd'], []]);
    });
    it('beside the announcement that waits: a question each, and each goes after its own yes', async () => {
      await save(); await post(); await run(1); await run(2); expect(await open()).toHaveLength(2);
      await answerLate('approve'); await run(3); expect(runners()).toEqual(['c day_session_late', 'd day_session_late']);
      await say((await open())[0], 'approve'); await run(4); expect(runners()).toEqual(['c day_session', 'c day_session_late', 'd day_session', 'd day_session_late']);
    });
    it.each(['deleted', 'taken down'])('the session is %s: neither goes', async (how) => {
      await save(); await post(); await run(1); await run(2); await answerLate('approve');
      if (how === 'deleted') expect(await remove()).toBe(200); else await save({ publish: false });
      expect(states()).toEqual(['day_session changed', 'day_session_late changed']); await run(4); expect(got()).toEqual([]);
    });
    it.each([['the session is deleted', remove], ['the session is taken down', () => save({ publish: false })], ['the notice is withdrawn', withdraw]] as Array<[string, () => Promise<unknown>]>)('%s and nothing could be called off: the notice does not go after a yes', async (_n, go) => {
      await save(); await post(); await run(1); await run(2); await deaf(go);
      expect(states()).toEqual(['day_session waiting', 'day_session_late waiting']);
      await answerLate('approve'); await run(4); expect([got(), states()]).toEqual([[], ['day_session waiting', 'day_session_late changed']]);
    });
    it.each([['withdrawn', withdraw], ['taken back by another hour', () => save({ startTime: '07:00' })]] as Array<[string, () => Promise<unknown>]>)('%s: its question goes, and the announcement waits as before', async (_n, go) => {
      await save(); const at0 = marked(); await post(); await run(1); await run(2); await go();
      expect([states(), marked()]).toEqual([['day_session waiting', 'day_session_late changed'], at0]);
      expect(field(await read())).toEqual([undefined, 'needed', true, undefined]);
      await say((await open())[0], 'approve'); await run(3); expect(runners()).toEqual(['c day_session', 'd day_session']);
    });
    it('another notice in its place: only the new one is asked about', async () => {
      await save(); await post(); await post(20); await run(1); await run(2);
      expect(states()).toEqual(['day_session waiting', 'day_session_late changed', 'day_session_late waiting']);
      expect((await open()).some((i) => (i.title + i.text).includes('10'))).toBe(false);
    });
    it.each(['refused', 'not answered', 'withdrawn', 'the session taken down'])('after the announcement went, a notice that is %s leaves it as told', async (how) => {
      await save(); await run(1); await run(2); await say((await items())[0], 'approve'); await run(3); const at0 = marked(), seen = got();
      await post(); await run(4); await run(5);
      if (how === 'refused') await answerLate('stop'); if (how === 'withdrawn') await withdraw(); if (how === 'the session taken down') await save({ publish: false });
      await run(how === 'not answered' ? 80 : 6); const r = await read();
      expect([r.messageNotSent, r.messageWaits, r.session.notifiedAt, marked(), got()]).toEqual([undefined, undefined, at0, at0, seen]);
      await save(); await run(90); expect([await open(), got(), marked()]).toEqual([[], seen, at0]);
    });
    it('refused while the announcement still waits: the announcement waits', async () => {
      await save(); await post(); await run(1); await run(2); await answerLate('stop'); await run(3);
      expect([states(), field(await read())]).toEqual([['day_session waiting', 'day_session_late stopped'], [undefined, 'needed', true, undefined]]);
    });
  });

  it.each([['refused', 'stop', 5], ['not answered', null, 70]] as const)('%s: the form’s read says that it was not sent, and publishing again asks again', async (_n, a, later) => {
    await save(); await run(1); await run(2); if (a) await say((await items())[0], a);
    await run(later); const r = await read();
    expect([r.messageNotSent, r.messageWaits, r.session.notifiedAt, got()]).toEqual([true, undefined, null, []]);
    expect(field(await save())).toEqual([false, 'needed', true, undefined]);
    await run(later + 1); await run(later + 2); expect((await read()).messageNotSent).toBeUndefined();
    await say((await items()).find((i) => i.state === 'waiting')!, 'approve'); await run(later + 3);
    const end = await read(); expect([got(), end.messageNotSent, !!end.session.notifiedAt]).toEqual([['c', 'd'], undefined, true]);
    await save(); await run(later + 4); expect(got()).toEqual(['c', 'd']);
  });

  describe('kept out of the feed, then sent to the watches', () => {
    it('the gate on: one question to those it reached, and the answer says that it waits', async () => {
      expect(field(await save({ publish: false }))).toEqual([false, 'needed', undefined, undefined]);
      expect(await toWatches()).toEqual([200, { queued: 2, skipped: 0, messageWaits: true }]);
      await run(1); await run(2);
      const [i, ...more] = await items();
      expect([more, runners(), got()]).toEqual([[], [], []]);
      expect(i).toMatchObject({ state: 'waiting', audience: { total: 2 } });
      at(3); await say(i, 'approve'); await run(4); await run(5);
      expect([got(), runners()]).toEqual([['c', 'd'], ['c plan_pushed', 'd plan_pushed']]);
    });
    it('the gate on, "tell everybody" off: nobody is asked, nobody is told, and nothing is claimed', async () => {
      for (const publish of [true, false]) {
        expect(field(await save({ publish, notify: false }))).toEqual([false, 'needed', undefined, undefined]);
        expect(await toWatches()).toEqual([200, { queued: 2, skipped: 0 }]);
      }
      await run(1); await run(2);
      expect([await items(), runners(), got()]).toEqual([[], [], []]);
    });
    it('the gate on, and the question cannot be written: on the watches, and the answer says that it was lost', async () => {
      await save({ publish: false }); breaks('body');
      expect(await toWatches()).toEqual([200, { queued: 2, skipped: 0, messageLost: true }]);
      expect([apple().length, runners()]).toEqual([2, []]);
    });
    it.each([true, false])('the gate off ("tell everybody" %s): each Apple ack speaks, as before', async (notify) => {
      flags(); await save({ publish: false, notify });
      expect(await toWatches()).toEqual([200, { queued: 2, skipped: 0 }]);
      await run(1);
      expect([got(), runners(), await items()]).toEqual([['c', 'd'], ['c plan_pushed', 'd plan_pushed'], []]);
    });
  });
  it('the gate off: told at the save, and once more at each Apple ack, as before', async () => {
    flags(); await save(); await toWatches(); await run(1);
    expect([got(), runners(), await items()]).toEqual([['c', 'c', 'd', 'd'], ['c day_session', 'c plan_pushed', 'd day_session', 'd plan_pushed'], []]);
  });
});

describe('the week from the planner or the week setup', () => {
  it.each([['the planner', {}], ['the week setup', { notifyLines: undefined }]])('%s: one question for the week, and one message after the yes', async (_n, o) => {
    expect(await week(['a', 'b', 'c'], o)).toEqual(all(' waits'));
    await confirm(); await run(1);
    const [i, ...more] = await items();
    expect(more).toEqual([]);
    expect(i).toMatchObject({ state: 'waiting', audience: { total: 3 } });
    expect(`${i.title} ${i.text}`).toContain('יש תוכנית חדשה לשבוע'); expect(i.text).not.toContain('טמפו');
    expect(got()).toEqual([]);
    at(3); await say(i, 'approve'); await run(4); await run(5);
    expect([got(), told()]).toEqual([['a', 'b', 'c'], ['a plan_published', 'b plan_published', 'c plan_published']]);
  });
  it('"tell the runners" off: nobody is asked and nobody is told; one runner: as before', async () => {
    expect(await week(['a', 'b', 'c'], { notifyAthletes: false })).toEqual(all());
    await confirm(); await run(1);
    expect([told(), await items()]).toEqual([[], []]);
    expect(await week(['a'], {}, 'אחר')).toEqual(['a success']);
    expect(told()).toEqual(['a plan_pushed']);
  });
  it('days sent again: one question, that the week was updated', async () => {
    await week(['a', 'b', 'c'], { notifyAthletes: false });
    expect(await week(['a', 'b', 'c'], { wholeWeek: false, resend: true }, 'טמפו ארוך')).toEqual(all(' waits'));
    await run(1);
    const [i, ...more] = await items();
    expect(more).toEqual([]);
    expect(i).toMatchObject({ audience: { total: 3 } });
    expect(i.title).toBe('עדכון בתוכנית');
    at(3); await say(i, 'approve'); await run(4);
    expect(got()).toEqual(['a', 'b', 'c']);
  });
  /** What "update the watches" sends: the days that changed alone, to whoever has them. */
  const changed = () => post({ planId: plan, wholeWeek: false, resend: true, notifyAthletes: true, batches: [{ workouts: [w.workout(4, 'חדש')], athleteIds: ['a', 'b', 'c'] }] });
  const twoDays = async () => {
    w.tables.weekly_plans.length = 0; plan = w.plan(null, [4, 5], 'טמפו');
    await post({ planId: plan, wholeWeek: true, notifyAthletes: false, batches: [{ workouts: [w.workout(4, 'טמפו'), w.workout(5, 'טמפו')], athleteIds: ['a', 'b', 'c'] }] });
    expect([told(), got()]).toEqual([[], []]);
  };
  it('"update the watches" for one changed day: on the watches at once; one question; nobody is told before the yes, also at the Apple ack', async () => {
    await twoDays();
    expect(await changed()).toEqual(all(' waits'));
    expect(onAccount().filter((x) => x.startsWith(dateOf(4)))).toEqual([expect.stringContaining('חדש'), expect.stringContaining('חדש')]);
    await confirm(); await run(1); await run(2);
    const [i, ...more] = await items();
    expect([more, told(), got()]).toEqual([[], [], []]);
    expect(i).toMatchObject({ state: 'waiting', title: 'עדכון בתוכנית', audience: { total: 3 } });
    at(3); await say(i, 'approve'); await run(4); await run(5);
    expect([got(), told()]).toEqual([['a', 'b', 'c'], ['a plan_published', 'b plan_published', 'c plan_published']]);
  });
  it('"update the watches" for one changed day, the gate off: each hears of it at once, on an Apple Watch once more at its ack, and nobody is asked', async () => {
    flags(); await twoDays();
    expect(await changed()).toEqual(all());
    await confirm(); await run(1);
    expect([got(), told(), await items()]).toEqual([['a', 'b', 'c', 'c'], ['a plan_pushed', 'b plan_pushed', 'c plan_pushed', 'c plan_pushed'], []]);
  });
  const setup = { notifyLines: undefined };
  const again = { wholeWeek: false, resend: true };
  const recorded = () => w.tables.scheduled_notifications.filter((r) => r.kind === 'plan_told').map((r) => r.audience_id).sort();
  const open = async () => (await items()).filter((i) => i.state === 'waiting').map((i) => [i.title, i.audience.total]);
  const NEW = 'יש תוכנית חדשה לשבוע', CHANGED = 'עדכון בתוכנית';

  it('pressed twice within a minute: one yes, one push and one inbox row each', async () => {
    await week(['a', 'b', 'c'], { notifyAthletes: false });
    await week(['a', 'b', 'c'], again, 'טעות'); at(0.5); await week(['a', 'b', 'c'], again, 'מתוקן');
    await run(2);
    const [i, ...more] = await items();
    expect([more, i.audience.total]).toEqual([[], 3]);
    at(3); await say(i, 'approve'); await run(4); await run(5);
    expect([got(), told()]).toEqual([['a', 'b', 'c'], ['a plan_published', 'b plan_published', 'c plan_published']]);
  });
  it('a release that was cut goes on from where it was, and nobody hears it twice', async () => {
    await week(['a', 'b', 'c'], { notifyAthletes: false });
    await week(['a', 'b', 'c'], again, 'טעות'); at(0.5); await week(['a', 'b', 'c'], again, 'מתוקן');
    await run(2); at(3); await say((await items())[0], 'approve');
    const row = w.tables.app_settings.find((r) => String(r.key).startsWith(A.HELD_PREFIX))!, held = JSON.parse(row.value);
    const first = JSON.parse(w.tables.app_settings.find((r) => r.key === held.bodies[0])!.value).parts[0].o.athleteId;
    row.value = JSON.stringify({ ...held, state: 'sending', done: 1, sendingAt: new Date(Date.now() - 10 * MIN).toISOString() });
    await run(4); await run(8);
    expect(got()).toEqual(['a', 'b', 'c'].filter((x) => x !== first));
    expect((await items())[0].state).toBe('sent');
  });
  it('the week’s own message is asked about already: no second question, waiting or sent; an update is asked', async () => {
    await notifyAthletes(['a', 'b'].map((athleteId) => ({ athleteId, kind: 'plan_published', url: '/dashboard', about: WEEK, copy: () => ({ title: 'התוכנית פורסמה', body: 'x' }) })) as never);
    expect(await week(['a', 'b', 'c'], setup)).toEqual(all(' waits'));
    await run(1);
    expect((await open()).sort()).toEqual([['התוכנית פורסמה', 2], [NEW, 1]].sort());
    at(3); for (const i of await items()) await say(i, 'approve');
    await run(4); expect(got()).toEqual(['a', 'b', 'c']);
    at(10); await pack(['a']); // something else in between
    w.tables.workout_deliveries.length = 0;
    expect(await week(['a', 'b', 'c'], setup)).toEqual(all());
    await run(11); expect(await open()).toEqual([]);
    await week(['a', 'b', 'c'], again, 'חדש'); await run(13);
    expect(await open()).toEqual([[CHANGED, 3]]);
  });
  it('another week’s question does not stop this one', async () => {
    await notifyAthletes([{ athleteId: 'a', kind: 'plan_published', url: '/dashboard', about: '2026-12-27', copy: () => ({ title: 'שבוע אחר', body: 'x' }) }] as never);
    await week(['a', 'b', 'c'], setup); await run(1);
    expect(await open()).toContainEqual([NEW, 3]);
  });

  it('saturday_plan_push on: a week that nobody saw is asked about at the round hour, not here', async () => {
    flags('send_approval_gate', 'saturday_plan_push');
    w.tables.weekly_plans[0].status = 'draft';
    expect(await week(['a', 'b', 'c'], setup)).toEqual(all(' waits'));
    await run(1);
    expect([told(), await open(), recorded()]).toEqual([[], [], []]);
  });
  it('saturday_plan_push on, no hour is still to come (the week is running): asked here, and recorded once it is out', async () => {
    flags('send_approval_gate', 'saturday_plan_push');
    expect(await week(['a', 'b', 'c'])).toEqual(all(' waits'));
    await run(1);
    expect([got(), await open(), recorded()]).toEqual([[], [[NEW, 3]], []]);
    // While it waits they count as told; nobody else tells them.
    expect([...(await toldOfWeek(w.client, WEEK, 'club', ['a', 'b', 'c'])).keys()].sort()).toEqual(['a', 'b', 'c']);
    at(3); await say((await items())[0], 'approve'); await run(4);
    expect([got(), recorded()]).toEqual([['a', 'b', 'c'], ['a', 'b', 'c']]);
  });
  it.each([['a no', 'stop'], ['no answer', null]] as const)('saturday_plan_push on, %s: they were not told, and the next message about the week may tell them', async (_n, a) => {
    flags('send_approval_gate', 'saturday_plan_push');
    await week(['a', 'b', 'c']); await run(1);
    if (a) await say((await items())[0], a);
    await run(3); if (!a) await run(65);
    expect([got(), recorded(), (await toldOfWeek(w.client, WEEK, 'club', ['a', 'b', 'c'])).size]).toEqual([[], [], 0]);
  });
  it('saturday_plan_push on, a correction: asked, and whoever was never told of the week is recorded once it is out', async () => {
    flags('send_approval_gate', 'saturday_plan_push');
    await claimTold(w.client, WEEK, 'club', ['a'], 'publish');
    await week(['a', 'b', 'c'], again); await run(1);
    expect([await open(), recorded()]).toEqual([[[CHANGED, 3]], ['a']]);
    at(3); await say((await items())[0], 'approve'); await run(4);
    expect([got(), recorded()]).toEqual([['a', 'b', 'c'], ['a', 'b', 'c']]);
  });

  /** As a send leaves it that was stopped before it came to `c`. */
  const cut = () => {
    const row = w.tables.app_settings.find((r) => r.key === WATCH_RESULTS_KEY)!, store = JSON.parse(row.value);
    Object.assign(store[WEEK].runners.c, { ok: false, waiting: true }); row.value = JSON.stringify(store);
  };
  it('a send that was cut before it asked: the next press asks for everybody', async () => {
    await week(['a', 'b', 'c'], setup); cut();
    w.tables.app_settings = w.tables.app_settings.filter((r) => !String(r.key).startsWith('send_approval'));
    at(5); expect(await week(['a', 'b', 'c'], setup)).toEqual(all(' waits'));
    await run(7); expect(await open()).toEqual([[NEW, 3]]);
  });
  it('a send that was cut after it asked, and the owner said no: only whoever it had not come to is asked about', async () => {
    await week(['a', 'b', 'c'], setup); cut();
    await run(1); await say((await items())[0], 'stop');
    at(5); await week(['a', 'b', 'c'], setup);
    await run(7); expect((await open()).map(([, n]) => n)).toEqual([1]);
  });

  it.each([['a week', () => week(['a', 'b', 'c'])], ['a library workout', () => pack(['a', 'b', 'c'])]])('%s, and the question cannot be written: the watches have it, and the coach reads that the message was not sent', async (_n, go) => {
    const from = w.client.from.bind(w.client);
    w.client.from = (t: string) => { const q = from(t), insert = q.insert?.bind(q); if (t === 'app_settings') q.insert = (r: { key?: string }) => (String(r.key).startsWith(A.BODY_PREFIX) ? Promise.resolve({ error: { code: '57014' } }) : insert(r)); return q; };
    expect(await go()).toEqual(all(' lost'));
    await run(1);
    expect([got(), await open()]).toEqual([[], []]);
  });
});

it('the mark on an Apple row that stayed follows the last send, with no new row', async () => {
  await week(['a', 'c'], { notifyAthletes: false });
  const [first] = apple();
  expect(first.workout_data).toHaveProperty('unsaid', true);
  await week(['c']);
  expect(apple().map((r) => [r.id, 'unsaid' in (r.workout_data as object)])).toEqual([[first.id, false]]);
  await week(['a', 'c'], { notifyAthletes: false });
  expect(apple().map((r) => [r.id, 'unsaid' in (r.workout_data as object)])).toEqual([[first.id, true]]);
});
