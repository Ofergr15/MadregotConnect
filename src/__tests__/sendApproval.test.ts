import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID, SUPER_USER_EMAIL } from '@/lib/constants';
import { SURVEY_REMIND_BODY } from '@/lib/notifications/copy';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';

/**
 * Item 142 (switch send_approval_gate): a message to a group waits for the owner's yes; no answer = not sent. The real transport, the
 * real minute job and the real routes over the memory database; the phones are lib/push-dry-run. Made-up people, nothing leaves here.
 */
let fails: (q: QueryLog) => boolean = () => false;
const db = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'gender', 'avatar_url', 'coach_id', 'group_id', 'is_academy', 'is_youth', 'role', 'status', 'approved', 'email', 'notification_prefs', 'extra_roles', 'is_test_account', 'last_seen_at', 'notifications_seen_at', 'created_at'],
    scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'title_en', 'body_en', 'url', 'image_url', 'audience_type', 'audience_id', 'schedule_type', 'recur_interval', 'recur_unit', 'next_run_at', 'actor_athlete_id', 'object_id', 'dedup_key', 'survey_id',
      'status', 'last_sent_at', 'sent_count', 'created_by', 'created_at', 'updated_at', 'read_at'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
    push_subscriptions: ['id', 'endpoint', 'p256dh', 'auth', 'athlete_id', 'created_at', 'last_success_at', 'user_agent'],
    app_settings: ['key', 'value', 'updated_at'],
    athlete_follows: ['follower_id', 'followee_id'], groups: ['id', 'name'], athlete_blocks: ['blocker_athlete_id', 'blocked_athlete_id'],
    push_deliveries: ['nid', 'athlete_id', 'subscription_id', 'kind', 'title', 'accepted', 'error'],
  },
  unique: { app_settings: [['key']] },
  fail: (q) => (fails(q) ? { code: '57014', message: 'canceling statement due to statement timeout' } : null),
});
const session = { user: { isSuperUser: true, name: 'the owner', email: SUPER_USER_EMAIL, athleteId: 'owner' } as object | null };
vi.unmock('@/lib/notifications/send-approval-switch');
vi.mock('@/lib/group-chat/switch', () => ({ havePackChat: async (_db: unknown, ids: string[]) => new Set(ids) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/stream/unread', () => ({ streamUnreadForAthlete: async () => 0, streamUnreadForAthletes: async () => new Map() }));
vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => null }));
vi.mock('@/lib/cron/auth', async (orig) => ({ ...(await orig<object>()), cronAuthDenied: () => null }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));
vi.mock('@/lib/feed/announce', () => ({ publishAnnouncement: async () => undefined }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => (session.user ? { ok: true, user: session.user } : { ok: false, status: 401, error: 'Unauthorized' }) }));

const { notifyTeammatesOfActivity, notifyAthletes, notifyAthlete, persistNotifications, sendPushDetailed, subscriptionsForAthletes } = await import('@/lib/push');
const { setPushDryRun } = await import('@/lib/push-dry-run');
const A = await import('@/lib/notifications/send-approval');
const { pushGroupChatMessage } = await import('@/lib/group-chat/push-server');
const cron = await import('@/app/api/cron/notifications/route');
const list = await import('@/app/api/admin/send-approvals/route');
const answer = await import('@/app/api/admin/send-approvals/[id]/route');

const T0 = Date.parse('2026-12-29T10:00:00Z'), MIN = 60_000;
const phones: string[] = [];
const got = () => phones.filter((p) => p !== 'owner').sort();
const asks = () => phones.filter((p) => p === 'owner').length;
const at = (min: number) => { vi.setSystemTime(T0 + min * MIN); A.resetSendApprovalMemo(); };
const run = async (min: number) => { at(min); const r = await cron.GET(new Request('http://x.test/api/cron/notifications', { headers: { authorization: 'Bearer test' } }) as never); expect(r.status).toBe(200); };
type Item = { id: string; version: string; state: string; text: string; title: string; asked: boolean; reason: string | null; sentCount: number | null; titleEn: string | null; bodyEn: string | null; dueAt: string | null; answerBy: string; decidedAt: string | null; decidedBy: string | null; audience: object };
const items = async (): Promise<Item[]> => (await (await list.GET(new Request('http://x.test'))).json()).items;
const say = async (i: Pick<Item, 'id' | 'version'>, a: string) => {
  const r = await answer.POST(new Request('http://x.test', { method: 'POST', body: JSON.stringify({ answer: a, version: i.version }) }), { params: Promise.resolve({ id: i.id }) });
  return { status: r.status, body: await r.json() };
};
const flag = (on: boolean) => { db.tables.feature_enablements = [{ feature: 'send_approval_gate', scope_type: 'club', scope_id: '*', enabled: on }]; };
const inbox = (kind: string) => db.tables.scheduled_notifications.filter((r) => r.kind === kind && r.audience_type === 'athlete').map((r) => r.audience_id).sort();
const event = (who: string[], body = 'שישי בבוקר') => notifyAthletes(who.map((athleteId) => ({ athleteId, kind: 'event_new', url: '/e/1', copy: () => ({ title: 'אירוע חדש', body }) })) as never);
const row = (o: object = {}) => db.tables.scheduled_notifications.push({ id: 'r1', kind: 'custom', title_he: 'הודעה', body_he: 'מחר בשש', title_en: null, body_en: null, url: '/m', image_url: null, audience_type: 'all', audience_id: null, schedule_type: 'once_at',
  recur_interval: null, recur_unit: null, next_run_at: new Date(T0 + 120 * MIN).toISOString(), survey_id: null, status: 'scheduled', last_sent_at: null, sent_count: 0, created_by: null, created_at: new Date(T0 - MIN).toISOString(), ...o });
const bodies = () => db.tables.app_settings.filter((r) => String(r.key).startsWith(A.BODY_PREFIX));
const theRow = () => db.tables.scheduled_notifications.find((r) => r.id === 'r1')!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  fails = () => false; phones.length = 0; A.resetSendApprovalMemo();
  session.user = { isSuperUser: true, name: 'the owner', email: SUPER_USER_EMAIL, athleteId: 'owner' };
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockClear().mockImplementation(() => {});
  setPushDryRun((d) => { phones.push(d.subscriptionId.replace('d-', '')); return { ok: true }; });
  const who = (id: string, o: object = {}) => ({ id, name: id, coach_id: COACH_ID, group_id: 'g1', is_academy: false, role: 'runner', status: 'active', approved: true, email: `${id}@example.test`, notification_prefs: { quietHours: { enabled: false } }, ...o });
  db.tables.athletes = [who('p1'), who('p2', { is_academy: true }), who('p3', { role: 'coach' }), who('owner', { role: 'admin', email: SUPER_USER_EMAIL })];
  db.tables.push_subscriptions = db.tables.athletes.map((a) => ({ id: `d-${a.id}`, endpoint: `https://x.test/${a.id}`, p256dh: 'k', auth: 'a', athlete_id: a.id, created_at: '2026-11-30T00:00:00Z', last_success_at: '2026-12-01T09:00:00Z', user_agent: 'ua' }));
  db.tables.app_settings = []; db.tables.push_deliveries = []; db.tables.scheduled_notifications = [];
  flag(true);
});
afterAll(() => { setPushDryRun(null); vi.useRealTimers(); });

describe('switch off', () => {
  it('everything goes as before, and nothing is written down', async () => {
    flag(false);
    await event(['p1', 'p2']);
    expect(got()).toEqual(['p1', 'p2']);
    row();
    await run(119);
    expect(got()).toEqual(['p1', 'p2']);
    await run(120);
    expect(theRow().status).toBe('sent');
    expect(got()).toEqual(['p1', 'p1', 'p2', 'p2', 'p3']);
    expect([asks(), db.tables.app_settings]).toEqual([0, []]);
    expect(await items()).toEqual([]);
  });
});

describe('it was to wait, and the switch went off before it left', () => {
  const week = (first = false) => notifyAthletes([{ athleteId: 'p1', kind: 'plan_published', url: '/p', tells: { marks: [{ week: '2027-01-03', whose: 'club' }], ...(first ? { first: true } : {}) }, copy: () => ({ title: 'a', body: 'b' }) }] as never);
  const records = () => db.tables.scheduled_notifications.filter((r) => r.kind === 'plan_told');
  it('the record is there before the phone rings, so a stop in between tells nobody twice', async () => {
    flag(false);
    const before: unknown[] = [];
    setPushDryRun((d) => { before.push(...records().map((r) => r.title_en)); phones.push(d.subscriptionId.replace('d-', '')); return { ok: true }; });
    await week(true);
    expect([before, got(), records().map((r) => r.title_en)]).toEqual([['sending:club'], ['p1'], [null]]);
    expect((await week(true))[0]).toMatchObject({ value: { suppressed: true } });
    expect(got()).toEqual(['p1']);
  });
  it('not recorded = it does not go', async () => {
    flag(false);
    fails = (q) => q.table === 'scheduled_notifications' && q.op === 'upsert';
    expect((await week())[0]).toMatchObject({ value: { lost: true } });
    expect(got()).toEqual([]);
  });
});

describe('a send with no time of its own (a new event)', () => {
  it('waits, is asked about once with its text and its people, and goes once after "approve"', async () => {
    const r = await event(['p1', 'p2', 'p3']);
    expect(r.map((x) => (x as { value: object }).value)).toEqual(Array(3).fill({ subscriptions: 0, delivered: 0, held: true }));
    expect([got(), inbox('event_new'), await items()]).toEqual([[], [], []]);
    await run(1); await run(2);
    expect([got(), asks()]).toEqual([[], 1]);
    const [i] = await items();
    expect(i).toMatchObject({ state: 'waiting', title: 'אירוע חדש', text: 'שישי בבוקר', dueAt: null, answerBy: new Date(T0 + 61 * MIN).toISOString(), asked: true, reason: null, audience: { total: 3, roles: [{ key: 'runner', count: 1 }, { key: 'academy', count: 1 }, { key: 'staff', count: 1 }] } });
    at(5);
    expect(await say(i, 'approve')).toMatchObject({ status: 200, body: { item: { state: 'approved', decidedBy: 'the owner', decidedAt: new Date(T0 + 5 * MIN).toISOString() } } });
    expect(got()).toEqual([]);
    await run(6); await run(7); await run(30);
    expect([got(), inbox('event_new')]).toEqual([['p1', 'p2', 'p3'], ['p1', 'p2', 'p3']]);
    expect((await items())[0]).toMatchObject({ state: 'sent', sentCount: 3 });
  });

  it('no answer = not sent, also not later', async () => {
    await event(['p1']); await run(1);
    const [i] = await items();
    await run(62);
    expect((await items())[0]).toMatchObject({ state: 'expired', reason: 'no_answer', decidedAt: null, sentAt: null });
    expect(await say(i, 'approve')).toMatchObject({ status: 409, body: { error: 'decided', code: 'decided', item: { state: 'expired' } } });
    await run(63);
    expect(got()).toEqual([]);
  });

  it('stopped = not sent; "stop" after "approve" counts while nothing went', async () => {
    await event(['p1']); await run(1);
    const [i] = await items();
    await say(i, 'approve');
    expect(await say(i, 'stop')).toMatchObject({ status: 200, body: { item: { state: 'stopped' } } });
    expect(await say(i, 'approve')).toMatchObject({ status: 409, body: { error: 'decided' } });
    await run(3);
    expect([got(), (await items())[0].state]).toEqual([[], 'stopped']);
  });

  it('answered twice is one answer and one send; two runs at once send once', async () => {
    await event(['p1']); await run(1);
    const [i] = await items();
    expect((await Promise.all([say(i, 'approve'), say(i, 'approve')])).map((r) => r.status)).toEqual([200, 200]);
    at(2);
    await Promise.all([run(2), run(2)]);
    expect(got()).toEqual(['p1']);
    expect((await say(i, 'approve')).body.item.state).toBe('sent');
  });

  it('a version that is not the one that waits: 409, nothing decided', async () => {
    await event(['p1']); await run(1);
    const [i] = await items();
    expect(await say({ id: i.id, version: 'old' }, 'approve')).toMatchObject({ status: 409, body: { error: 'changed', item: { version: i.version, state: 'waiting' } } });
    await run(2);
    expect(got()).toEqual([]);
  });

  it('the same send with other words is another question', async () => {
    await event(['p1']); await run(1);
    await say((await items())[0], 'approve'); await run(2);
    await event(['p1'], 'נדחה לשבת'); await run(3);
    expect(got()).toEqual(['p1']);
    expect((await items()).map((i) => [i.text, i.state])).toEqual([['נדחה לשבת', 'waiting'], ['שישי בבוקר', 'sent']]);
  });

  it('a run that was cut is finished by a later one, and nobody gets it twice', async () => {
    const many = Array.from({ length: 30 }, (_, n) => `m${n}`);
    db.tables.athletes.push(...many.map((id) => ({ ...db.tables.athletes[0], id, email: `${id}@example.test` })));
    db.tables.push_subscriptions.push(...many.map((id) => ({ ...db.tables.push_subscriptions[0], id: `d-${id}`, endpoint: `https://x.test/${id}`, athlete_id: id })));
    await event(many); await run(1);
    await say((await items())[0], 'approve');
    // The database stops taking the record's progress after the first 25.
    let saves = 0;
    fails = (q) => q.table === 'app_settings' && q.op === 'update' && ++saves > 2;
    await run(2);
    expect(got()).toHaveLength(25);
    fails = () => false;
    await run(3);
    expect(got()).toHaveLength(25);
    await run(6);
    expect(new Set(got()).size).toBe(30);
    expect(got()).toHaveLength(30);
    // The first 25 were being sent when it was cut: whether it reached them is not known, and the list says so.
    expect((await items())[0]).toMatchObject({ state: 'sent', notKnown: 25 });
  });

  it('a run that was not cut has nobody "not known"', async () => {
    await event(['p1', 'p2']); await run(1);
    await say((await items())[0], 'approve'); await run(2);
    const [i] = await items();
    expect(i.state).toBe('sent');
    expect(i).not.toHaveProperty('notKnown');
  });

  it('the push and the inbox of one broadcast are one question', async () => {
    await sendPushDetailed(await subscriptionsForAthletes(['p1', 'p2']), { title: 'כותרת', body: 'גוף', url: '/n', kind: 'news' } as never);
    await persistNotifications(['p1', 'p2'].map((athleteId) => ({ athleteId, kind: 'news', title: 'כותרת', body: 'גוף', url: '/n' })));
    await run(1);
    const all = await items();
    expect(all).toHaveLength(1);
    expect([got(), inbox('news')]).toEqual([[], []]);
    await say(all[0], 'approve'); await run(2);
    expect([got(), inbox('news')]).toEqual([['p1', 'p2'], ['p1', 'p2']]);
  });

  it('what is one to one goes at once, without a read of the switch', async () => {
    fails = (q) => q.table === 'app_settings' && q.op !== 'select';
    await notifyAthlete({ athleteId: 'p1', kind: 'like', url: '/f', copy: () => ({ title: 'ט', body: 'ב' }) } as never);
    expect(got()).toEqual(['p1']);
  });

  it('the owner was not asked (no phone): still on the list, and the record says so', async () => {
    db.tables.push_subscriptions = db.tables.push_subscriptions.filter((s) => s.athlete_id !== 'owner');
    await event(['p1']); await run(1);
    expect((await items())[0]).toMatchObject({ state: 'waiting', asked: false });
    expect(inbox('send_approval')).toEqual(['owner']);
    await run(62);
    expect((await items())[0]).toMatchObject({ state: 'expired', reason: 'not_asked' });
    expect(got()).toEqual([]);
  });
});

describe('a message with a time (a row of the minute job)', () => {
  it('is asked an hour before, and goes at its time once approved', async () => {
    row();
    await run(59);
    expect(await items()).toEqual([]);
    await run(61);
    const [i] = await items();
    expect(i).toMatchObject({ state: 'waiting', dueAt: new Date(T0 + 120 * MIN).toISOString(), answerBy: new Date(T0 + 120 * MIN).toISOString(), audience: { total: 3 } });
    expect(asks()).toBe(1);
    await say(i, 'approve'); await run(119);
    expect([got(), theRow().status]).toEqual([[], 'scheduled']);
    await run(120); await run(121);
    expect([got(), theRow().status]).toEqual([['p1', 'p2', 'p3'], 'sent']);
    expect((await items())[0]).toMatchObject({ state: 'sent', sentCount: 3 });
  });

  it.each([['no answer', null], ['stopped', 'stop']])('%s: cancelled, nobody gets it', async (_n, a) => {
    row(); await run(61);
    if (a) await say((await items())[0], a);
    await run(120); await run(121);
    expect([got(), theRow().status]).toEqual([[], 'cancelled']);
  });

  it('a repeating one goes on to its next time, and is asked about again then', async () => {
    row({ schedule_type: 'recurring', recur_interval: 1, recur_unit: 'day' }); await run(61);
    await run(120);
    expect([got(), theRow().status, Date.parse(theRow().next_run_at)]).toEqual([[], 'scheduled', T0 + 120 * MIN + 1440 * MIN]);
    await run(1440 + 61);
    expect((await items()).map((i) => i.state)).toEqual(['waiting', 'expired']);
  });

  it('its text changed after the yes: the yes is not for this text', async () => {
    row(); await run(61);
    const [old] = await items();
    await say(old, 'approve');
    theRow().body_he = 'מחר בשבע'; await run(70);
    const now = (await items()).find((i) => i.state === 'waiting')!;
    expect(now.text).toBe('מחר בשבע');
    await run(120);
    expect(got()).toEqual([]);
    await say(now, 'approve'); await run(131);
    expect(got()).toEqual(['p1', 'p2', 'p3']);
  });

  it('its text changed while it waits: an answer to the old question is refused with the new one', async () => {
    row(); await run(61);
    const [old] = await items();
    theRow().body_he = 'מחר בשבע'; await run(62);
    expect(await say(old, 'approve')).toMatchObject({ status: 409, body: { error: 'changed', item: { text: 'מחר בשבע', state: 'waiting' } } });
  });

  it('written to go now: a full hour from the question, and it goes a minute after the yes', async () => {
    row({ next_run_at: new Date(T0).toISOString() }); await run(1);
    const [i] = await items();
    expect(i.answerBy).toBe(new Date(T0 + 61 * MIN).toISOString());
    await run(20);
    expect(got()).toEqual([]);
    await say(i, 'approve'); await run(21);
    expect(got()).toEqual(['p1', 'p2', 'p3']);
  });
});

describe('the same words at two hours, minutes apart', () => {
  const time = (min: number) => new Date(T0 + min * MIN).toISOString();
  const two = () => { row({ next_run_at: time(121) }); row({ id: 'r2', next_run_at: time(128) }); };
  const states = () => ['r1', 'r2'].map((id) => db.tables.scheduled_notifications.find((r) => r.id === id)!.status);
  const byHour = async () => (await items()).sort((a, b) => a.dueAt!.localeCompare(b.dueAt!));

  it('two questions, each with its own hour and answered until then', async () => {
    two(); await run(61); await run(68);
    expect((await byHour()).map((i) => [i.state, i.dueAt, i.answerBy])).toEqual([['waiting', time(121), time(121)], ['waiting', time(128), time(128)]]);
    expect(asks()).toBe(2);
  });
  it('the first went: the second can still be stopped, and nothing goes twice', async () => {
    two(); await run(61); await run(68);
    for (const i of await byHour()) await say(i, 'approve');
    await run(121);
    expect([got(), states()]).toEqual([['p1', 'p2', 'p3'], ['sent', 'scheduled']]);
    expect(await say((await byHour()).at(-1)!, 'stop')).toMatchObject({ status: 200, body: { item: { state: 'stopped' } } });
    await run(128); await run(129);
    expect([got(), states()]).toEqual([['p1', 'p2', 'p3'], ['sent', 'cancelled']]);
  });
  it.each([['first', 0, 121], ['second', 1, 128]])('only the %s approved: only it goes, at its hour', async (_n, k, min) => {
    two(); await run(61); await run(68);
    await say((await byHour())[k], 'approve');
    await run(min - 1);
    expect(got()).toEqual([]);
    for (const m of [min, 128, 129, 140]) await run(m);
    expect([got(), states()]).toEqual([['p1', 'p2', 'p3'], k ? ['cancelled', 'sent'] : ['sent', 'cancelled']]);
  });
  it('both approved: each goes once, at its hour', async () => {
    two(); await run(61); await run(68);
    for (const i of await byHour()) await say(i, 'approve');
    await run(127);
    expect(got()).toEqual(['p1', 'p2', 'p3']);
    await run(128); await run(129);
    expect([got(), states()]).toEqual([['p1', 'p1', 'p2', 'p2', 'p3', 'p3'], ['sent', 'sent']]);
  });
  it.each([['on an hour', 'once_at', [120, 120]], ['written to go now, seconds apart', 'now', [0, 0.05]]])('one message to two packs, %s: one question, and one answer for both', async (_n, schedule_type, [a, b]) => {
    db.tables.athletes.find((p) => p.id === 'p2')!.group_id = 'g2';
    row({ schedule_type, next_run_at: time(a), audience_type: 'group', audience_id: 'g1' });
    row({ id: 'r2', schedule_type, next_run_at: time(b), audience_type: 'group', audience_id: 'g2' });
    await run(a ? 61 : 1);
    const [i, ...more] = await items();
    expect([more, asks()]).toEqual([[], 1]);
    await say(i, 'approve'); await run(a || 2);
    expect(states()).toEqual(['sent', 'sent']);
    expect(got()).toContain('p2');
  });
  it('with the switch off: each goes at its hour, once, and nothing is asked or written down', async () => {
    flag(false); two();
    await run(68); await run(120);
    expect(got()).toEqual([]);
    await run(121); await run(127);
    expect([got(), states()]).toEqual([['p1', 'p2', 'p3'], ['sent', 'scheduled']]);
    await run(128); await run(129);
    expect([got(), states()]).toEqual([['p1', 'p1', 'p2', 'p2', 'p3', 'p3'], ['sent', 'sent']]);
    expect([asks(), db.tables.app_settings]).toEqual([0, []]);
  });
});

describe('not read = not sent, and not lost', () => {
  const reads = () => { let n = 0; fails = (q) => q.table === 'feature_enablements' && ++n > 0; return () => n; };
  it('the switch not read: the next sends of the same seconds do not each wait for it again', async () => {
    const n = reads();
    await expect(A.sendApprovalOn()).rejects.toThrow();
    const first = n();
    await expect(A.sendApprovalOn()).rejects.toThrow();
    expect(n()).toBe(first);
    vi.setSystemTime(Date.now() + 6_000); fails = () => false;
    expect(await A.sendApprovalOn()).toBe(true);
    vi.setSystemTime(Date.now() + 6_000);
    const again = reads();
    expect([await A.sendApprovalOn(), await A.sendApprovalOn(), again()]).toEqual([true, true, 1]); // what was known holds
  });
  it('off, and the switch hangs after a due row was claimed: the row goes, on the answer this run has', async () => {
    flag(false); row();
    fails = (q) => {
      if (q.table === 'scheduled_notifications' && q.op === 'update') { A.resetSendApprovalMemo(); vi.setSystemTime(Date.now() + 8_000); }
      return q.table === 'feature_enablements' && theRow().status === 'sent';
    };
    await run(120);
    expect([got(), theRow().status, bodies()]).toEqual([['p1', 'p2', 'p3'], 'sent', []]);
  });
  it('the approvals: a due row stays as it is and goes when they are read', async () => {
    row(); await run(61); await say((await items())[0], 'approve');
    fails = (q) => q.table === 'app_settings' && q.filters.some((f) => f.includes('send_approval'));
    await run(120);
    expect([got(), theRow().status]).toEqual([[], 'scheduled']);
    expect((await list.GET(new Request('http://x.test'))).status).toBe(503);
    fails = () => false;
    await run(121);
    expect(got()).toEqual(['p1', 'p2', 'p3']);
  });
  it('the switch: a due row is not marked, and goes on the next run', async () => {
    row(); await run(61); await say((await items())[0], 'approve');
    fails = (q) => q.table === 'feature_enablements';
    await run(120);
    expect([got(), theRow().status]).toEqual([[], 'scheduled']);
    fails = () => false;
    await run(121);
    expect(got()).toEqual(['p1', 'p2', 'p3']);
  });
  it.each([['off', false], ['on', true]])('the switch, for a send with no time of its own: kept; when it is read and %s, it is sent once or asked about', async (_m, on) => {
    flag(on);
    fails = (q) => q.table === 'feature_enablements';
    expect((await event(['p1', 'p2']))[0]).toMatchObject({ value: { held: true } });
    await sendPushDetailed(await subscriptionsForAthletes(['p3']), { title: 't', body: 'b', kind: 'news' } as never);
    await run(1); // still not read
    expect([got(), asks(), bodies().length]).toEqual([[], 0, 2]);
    fails = () => false;
    await run(2); await run(3);
    if (on) {
      expect([got(), asks()]).toEqual([[], 2]);
      for (const i of await items()) await say(i, 'approve');
    } else expect(asks()).toBe(0);
    await run(4); await run(5);
    expect([got(), bodies()]).toEqual([['p1', 'p2', 'p3'], []]);
    expect(vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes('kept without a question')).map((c) => c.at(-1)).sort()).toEqual([1, 2]);
  });
  it('the switch went off between the two reads: sent by the minute job, not left waiting', async () => {
    await A.sendApprovalOn();
    const held = A.holdParts('event_new', '/e/1', [{ t: 'one', o: { athleteId: 'p1', kind: 'event_new', url: '/e/1' }, he: { title: 'ט', body: 'ב' }, en: { title: 'ט', body: 'ב' } }], [{ title: 'ט', body: 'ב', ids: ['p1'] }]);
    await held;
    expect(bodies()).toHaveLength(1);
    db.tables.app_settings = []; flag(false); at(0);
    await A.holdParts('event_new', '/e/1', [{ t: 'one', o: { athleteId: 'p1', kind: 'event_new', url: '/e/1' }, he: { title: 'ט', body: 'ב' }, en: { title: 'ט', body: 'ב' } }], [{ title: 'ט', body: 'ב', ids: ['p1'] }]);
    await run(2);
    expect([got(), asks(), bodies()]).toEqual([['p1'], 0, []]);
  });
  it('the people are kept but their question was not written: the minute job asks, and it goes once', async () => {
    fails = (q) => q.table === 'app_settings' && q.op === 'select';
    expect((await event(['p1', 'p2']))[0]).toMatchObject({ value: { held: true } });
    fails = () => false;
    expect([bodies().length, await items()]).toEqual([1, []]);
    await run(2);
    const [i, ...more] = await items();
    expect([more, i.audience]).toEqual([[], { total: 2, roles: [{ key: 'runner', count: 1 }, { key: 'academy', count: 1 }] }]);
    await say(i, 'approve'); await run(3); await run(9);
    expect([got(), bodies()]).toEqual([['p1', 'p2'], []]);
  });
  it('a question that could not be written: not sent, and the sender hears it', async () => {
    fails = (q) => q.table === 'app_settings' && q.op === 'insert';
    expect((await event(['p1', 'p2']))[0]).toMatchObject({ value: { lost: true } });
    expect(got()).toEqual([]);
    expect(vi.mocked(console.error).mock.calls.find((c) => String(c[0]).includes('LOST'))).toMatchObject([expect.any(String), 'event_new', 'people:', 2, expect.anything()]);
  });
  it('an answer that could not be saved is 503 and decides nothing', async () => {
    await event(['p1']); await run(1);
    const [i] = await items();
    fails = (q) => q.table === 'app_settings' && q.op === 'update';
    expect(await say(i, 'approve')).toMatchObject({ status: 503, body: { error: 'not_saved' } });
    fails = () => false;
    expect((await items())[0].state).toBe('waiting');
  });
});

describe('what is written and read', () => {
  const many = Array.from({ length: 150 }, (_, n) => `m${n}`);
  const seen: QueryLog[] = [];
  beforeEach(() => {
    db.tables.athletes.push(...many.map((id) => ({ ...db.tables.athletes[0], id, email: `${id}@example.test` })));
    seen.length = 0; fails = (q) => { if (q.table === 'app_settings') seen.push(q); return false; };
  });
  const writes = () => seen.filter((q) => q.op !== 'select').length;
  const lists = () => seen.filter((q) => q.op === 'select' && q.filters.some((f) => f.includes('send_approval:%'))).length;

  it('150 people are one row of people and one question; the question names nobody, and the people go when it ends', async () => {
    await event(many);
    expect([writes(), bodies().length, db.tables.app_settings.length]).toEqual([2, 1, 2]);
    await run(1);
    const [i] = await items();
    expect(i.audience).toMatchObject({ total: 150 });
    const record = () => String(db.tables.app_settings.find((r) => String(r.key).startsWith(A.HELD_PREFIX))!.value);
    expect(record()).not.toMatch(/"m\d+"/);
    expect(record().length).toBeLessThan(1500);
    await say(i, 'stop');
    expect([bodies(), (await items())[0].state]).toEqual([[], 'stopped']);
  });
  it('a quiet minute reads the list once, and nobody’s names', async () => {
    await event(many); await run(1); await run(2);
    seen.length = 0;
    await run(3);
    expect([lists(), writes(), seen.filter((q) => q.filters.some((f) => /^in/.test(f) && f.includes('key'))).length]).toEqual([1, 0, 0]);
  });
  it('two servers put two parts of one send aside at the same moment: one question, nobody lost', async () => {
    const part = (ids: string[]) => A.holdParts('event_new', '/e/9', ids.map((id) => ({ t: 'one' as const, o: { athleteId: id, kind: 'event_new', url: '/e/9' }, he: { title: 'ט', body: 'ב' }, en: { title: 'ט', body: 'ב' } })), [{ title: 'ט', body: 'ב', ids }]);
    const first = part(many.slice(0, 80));
    A.resetSendApprovalMemo(); // the second one has a queue of its own
    await Promise.all([first, part(many.slice(80))]);
    expect(bodies()).toHaveLength(2);
    await run(1);
    const all = await items();
    expect(all).toHaveLength(1);
    expect(all[0].audience).toMatchObject({ total: 150 });
  });
  it('stopped by nobody in time: its people are gone too', async () => {
    await event(['p1']); await run(1); await run(62);
    expect([bodies(), (await items())[0].state]).toEqual([[], 'expired']);
  });
});

describe('what is about one person never waits', () => {
  it('a finished run: its followers get the push and the inbox row at once', async () => {
    db.tables.athlete_follows = [{ follower_id: 'p1', followee_id: 'p2' }];
    db.tables.athletes.find((a) => a.id === 'p1')!.notification_prefs = { quietHours: { enabled: false }, teammates: true };
    expect(await notifyTeammatesOfActivity({ athleteId: 'p2', activityKey: 'k', activityId: 'a1', distanceMeters: 8200, startTime: null })).toBe(1);
    expect([got(), inbox('kudos_activity'), bodies()]).toEqual([['p1'], ['p1'], []]);
    await run(2);
    expect([asks(), await items()]).toEqual([0, []]);
  });
});

describe('who is staff', () => {
  const second = () => Object.assign(db.tables.athletes.find((a) => a.id === 'p2')!, { is_academy: false, role: 'runner', extra_roles: ['coach'] });
  const chat = (authorId: string) => pushGroupChatMessage(db.client, { groupId: 'g1', authorId, members: ['p1', 'p2'], text: 'מחר בשש' });
  it('a runner who is a coach as a second role: their message to the pack waits; a runner’s goes at once', async () => {
    second();
    await chat('p2');
    expect([got(), bodies().length]).toEqual([[], 1]);
    await chat('p1');
    expect([got(), bodies().length]).toEqual([['p2'], 1]);
  });
  it('and in the count they are staff', async () => {
    second();
    await event(['p1', 'p2']); await run(1);
    expect((await items())[0].audience).toEqual({ total: 2, roles: [{ key: 'runner', count: 1 }, { key: 'staff', count: 1 }] });
  });
});

describe('the people rows could not be taken away when it ended', () => {
  const DAY = 24 * 60;
  const noDelete = () => { fails = (q) => q.table === 'app_settings' && q.op === 'delete'; };
  const ended = async (how: 'stopped' | 'sent') => {
    await event(['p1', 'p2']); await run(1);
    noDelete();
    await say((await items())[0], how === 'sent' ? 'approve' : 'stop');
    await run(2);
    expect([bodies().length, (await items())[0].state, got()]).toEqual([1, how, how === 'sent' ? ['p1', 'p2'] : []]);
    phones.length = 0;
  };
  for (const how of ['stopped', 'sent'] as const) for (const [name, on] of [['on', true], ['switched off since', false]] as const) {
    it(`${how}, the gate ${name}: the next run takes them away, and nothing goes out`, async () => {
      await ended(how);
      flag(on); fails = () => false;
      await run(3);
      expect([bodies(), got(), asks()]).toEqual([[], [], 0]);
    });
    it(`${how}, the gate ${name}: the delete fails for four days; it is not sent and not asked about, then or later`, async () => {
      await ended(how);
      flag(on);
      for (const m of [DAY, 2 * DAY, 3 * DAY + 5, 4 * DAY]) await run(m);
      expect([bodies().length, got(), asks()]).toEqual([1, [], 0]);
      fails = () => false;
      await run(4 * DAY + 1); await run(4 * DAY + 2);
      expect([bodies(), got(), asks(), await items()]).toEqual([[], [], 0, []]);
    });
  }
  it.each([['off', false, 2 * 60 + 5], ['off', false, 5 * 60], ['on', true, 65], ['on', true, 5 * 60], ['on', true, DAY + 1], ['off', false, DAY + 1]] as const)('the switch not read, and then %s after a long time (%s, %s minutes): not sent, not asked, and the list says so with how many', async (_n, on, min) => {
    fails = (q) => q.table === 'feature_enablements';
    await event(['p1', 'p2']);
    flag(on); fails = () => false;
    await run(min); await run(min + 1); await run(min + 5);
    expect([got(), asks(), bodies(), inbox('event_new')]).toEqual([[], 0, [], []]);
    expect(await items()).toEqual([expect.objectContaining({ state: 'expired', reason: 'not_read', title: 'אירוע חדש', asked: false, decidedAt: null, sentAt: null, sentCount: null, audience: { total: 2, roles: [{ key: 'runner', count: 1 }, { key: 'academy', count: 1 }] } })]);
  });
  describe('the switch still not read', () => {
    const unread = (more: (q: QueryLog) => boolean = () => false) => { fails = (q) => q.table === 'feature_enablements' || more(q); };
    const notSent = expect.objectContaining({ state: 'expired', reason: 'not_read', title: 'אירוע חדש', asked: false, decidedAt: null, sentAt: null, sentCount: null, audience: { total: 2, roles: [{ key: 'runner', count: 1 }, { key: 'academy', count: 1 }] } });
    it.each([['on', true], ['off', false]])('after two hours it is on the list as not sent; read again, and %s: it stays so, and nothing goes out', async (_n, on) => {
      unread(); await event(['p1', 'p2']);
      await run(119); expect([bodies().length, await items()]).toEqual([1, []]);
      await run(121); await run(122);
      expect([await items(), bodies()]).toEqual([[notSent], []]);
      flag(on); fails = () => false;
      await run(123); await run(130); await run(DAY);
      expect([got(), asks(), inbox('event_new'), await items()]).toEqual([[], 0, [], [notSent]]);
    });
    it('younger than two hours, it waits: read again and off it goes once, on it is asked about', async () => {
      unread(); await event(['p1', 'p2']); await run(50);
      flag(false); fails = () => false; await run(51); await run(52);
      expect(got()).toEqual(['p1', 'p2']);
      phones.length = 0; unread(); at(60); await event(['p1', 'p2'], 'עוד אחת'); await run(110);
      flag(true); fails = () => false; await run(111); await run(112);
      expect([got(), asks()]).toEqual([[], 1]);
    });
    it('two runs at once: one line on the list', async () => {
      unread(); await event(['p1', 'p2']); at(130);
      await Promise.all([1, 2].map(() => cron.GET(new Request('http://x.test/api/cron/notifications') as never)));
      await run(131);
      expect([await items(), got()]).toEqual([[notSent], []]);
    });
    it('its question was written, and the minute job could not read the switch since: the same', async () => {
      await event(['p1', 'p2']); unread(); await run(59); expect(await items()).toEqual([]);
      await run(61); expect([await items(), bodies(), got(), asks()]).toEqual([[notSent], [], [], 0]);
    });
    it('one the owner was asked about, or said yes to, is left as it is', async () => {
      await event(['p1', 'p2']); await run(1);
      await say((await items())[0], 'approve');
      const before = JSON.stringify(db.tables.app_settings);
      unread(); await run(130);
      expect([JSON.stringify(db.tables.app_settings), got()]).toEqual([before, []]);
    });
    it('what is kept, its people, or the write not possible: nothing is sent or lost, and it is listed once it can be', async () => {
      unread(); await event(['p1', 'p2']);
      for (const [i, more] of [(q: QueryLog) => q.table === 'app_settings', (q: QueryLog) => q.table === 'athletes', (q: QueryLog) => q.table === 'app_settings' && q.op !== 'select'].entries()) { unread(more); await run(130 + i); expect([bodies().length, got()]).toEqual([1, []]); }
      unread(); await run(140);
      expect([await items(), bodies(), got()]).toEqual([[notSent], [], []]);
    });
    it('the switch was read all along, and only the minute job stood still: the old words', async () => {
      await event(['p1', 'p2']); await run(70);
      expect((await items()).map((i) => i.reason)).toEqual(['not_asked']);
    });
  });
  it('one that is too old beside a new one of the same kind: only the new one goes', async () => {
    fails = (q) => q.table === 'feature_enablements';
    await event(['p1']); at(3 * 60); await event(['p2']);
    flag(false); fails = () => false;
    await run(3 * 60 + 2); await run(3 * 60 + 3);
    expect([got(), (await items()).map((i) => [i.state, i.audience])]).toEqual([['p2'], expect.arrayContaining([['sent', expect.anything()], ['expired', expect.objectContaining({ total: 1 })]])]);
  });
  it('its people cannot be counted: not sent, and listed once they are', async () => {
    fails = (q) => q.table === 'feature_enablements';
    await event(['p1', 'p2']);
    flag(false); fails = (q) => q.table === 'athletes' && q.filters.some((f) => f.includes('p1'));
    await run(3 * 60); expect([got(), (await items()).filter((i) => i.state === 'sent')]).toEqual([[], []]);
    fails = () => false; await run(3 * 60 + 1);
    expect([got(), (await items()).map((i) => i.state)]).toEqual([[], ['expired']]);
  });
  it.each([['on', true], ['off', false]])('a part of it is missing, the gate %s: closed at once as not sent, without a number, and no error every minute', async (_n, on) => {
    fails = (q) => q.table === 'feature_enablements';
    await event(['p1']); await sendPushDetailed(await subscriptionsForAthletes(['p2']), { title: 't', body: 'b', kind: 'event_new', url: '/e/1' } as never);
    flag(on); fails = (q) => q.table === 'athletes';
    await run(3 * 60); expect([bodies().length, await items()]).toEqual([2, []]);
    db.tables.app_settings.splice(db.tables.app_settings.indexOf(bodies()[0]), 1); fails = () => false;
    vi.mocked(console.error).mockClear(); await run(3 * 60 + 1); await run(3 * 60 + 2);
    expect(await items()).toEqual([expect.objectContaining({ state: 'expired', reason: 'not_read', audience: { total: 0, roles: [] } })]);
    expect([got(), asks(), bodies(), vi.mocked(console.error).mock.calls]).toEqual([[], 0, [], []]);
  });
  it('kept without a question for more than a day: not sent, and the log says how many', async () => {
    fails = (q) => q.table === 'feature_enablements';
    await event(['p1', 'p2']);
    flag(false); fails = () => false;
    await run(DAY + 1);
    expect([bodies(), got(), asks()]).toEqual([[], [], 0]);
    expect(vi.mocked(console.error).mock.calls.find((c) => String(c[0]).includes('more than a day'))).toEqual([expect.any(String), 'event_new', 'people:', 2]);
  });
});

describe('session photos told in the app only', () => {
  const tell = async (ids: string[] | null) => (await import('@/lib/quality-session/photos-server')).tellInApp(db.client, { ids, copy: { title: 'תמונות', body: 'מהאימון' }, url: '/feed?item=1', by: null });
  it('the gate off: one row for everyone, or one for each who came, as before', async () => {
    flag(false);
    expect([await tell(null), await tell(['p1', 'p2'])]).toEqual([-1, 2]);
    expect(db.tables.scheduled_notifications.map((r) => [r.audience_type, r.audience_id, r.status])).toEqual([['all', null, 'sent'], ['athlete', 'p1', 'sent'], ['athlete', 'p2', 'sent']]);
  });
  it('the gate on: nothing in the inbox before the yes; after it, a row for each, and no push', async () => {
    expect(await tell(['p1', 'p2'])).toBe(0);
    await run(1);
    expect([inbox('session_photos'), (await items())[0].audience]).toEqual([[], { total: 2, roles: [{ key: 'runner', count: 1 }, { key: 'academy', count: 1 }] }]);
    await say((await items())[0], 'approve'); await run(2);
    expect([inbox('session_photos'), got()]).toEqual([['p1', 'p2'], []]);
  });
  it('the gate on, everyone: a row for each member, but not for who is under 21 and not for a test account', async () => {
    at(100); // the list of who is under 21 is remembered for a minute
    Object.assign(db.tables.athletes.find((a) => a.id === 'p1')!, { is_youth: true });
    Object.assign(db.tables.athletes.find((a) => a.id === 'p2')!, { is_test_account: true });
    await tell(null); await run(101);
    expect((await items())[0].audience).toMatchObject({ total: 2 });
    await say((await items())[0], 'approve'); await run(102);
    expect(inbox('session_photos')).toEqual(['owner', 'p3']);
  });
  it('the members, or who is under 21, not read: it throws, and does not answer "nobody"', async () => {
    const { inboxMembers } = await import('@/lib/quality-session/photos-server');
    fails = (q) => q.table === 'athletes';
    await expect(inboxMembers(db.client)).rejects.toMatchObject({ name: 'PeopleNotRead' });
    (await import('@/lib/youth/world')).clearYouthCache();
    fails = (q) => q.table === 'athletes' && q.filters.some((f) => f.includes('is_youth'));
    await expect(inboxMembers(db.client)).rejects.toMatchObject({ name: 'PeopleNotRead' });
  });
});

describe('a group kind to one person, by the owner’s list', () => {
  const nudge = () => A.toOnePerson('read_nudge', () => notifyAthlete({ athleteId: 'p1', kind: 'academy_read_nudge', url: '/a', copy: () => ({ title: 'ט', body: 'ב' }) } as never));
  it('held today; "exempt" lets that one go at once, and the same kind to a group still waits', async () => {
    const { OWNER_ASKED } = await import('@/lib/notifications/send-approval-kinds');
    await nudge();
    expect([got(), bodies().length]).toEqual([[], 1]);
    OWNER_ASKED['one_person:read_nudge'] = 'exempt';
    try {
      await nudge();
      expect([got(), bodies().length]).toEqual([['p1'], 1]);
      await notifyAthletes(['p1', 'p2'].map((athleteId) => ({ athleteId, kind: 'academy_read_nudge', url: '/b', copy: () => ({ title: 'ט', body: 'ב' }) })) as never);
      expect([got(), bodies().length]).toEqual([['p1'], 2]);
    } finally { OWNER_ASKED['one_person:read_nudge'] = 'held'; }
  });
});

describe('stopped, and then the gate is switched off before its hour', () => {
  it('a timed message: the next minute takes it off, so it does not go', async () => {
    row(); await run(61);
    await say((await items())[0], 'stop'); await run(62);
    expect(theRow().status).toBe('cancelled');
    flag(false); await run(120); await run(121);
    expect([got(), theRow().status]).toEqual([[], 'cancelled']);
  });
  it('a repeating one goes on to its next time at once', async () => {
    row({ schedule_type: 'recurring', recur_interval: 1, recur_unit: 'day' }); await run(61);
    await say((await items())[0], 'stop'); await run(62);
    expect([theRow().status, Date.parse(theRow().next_run_at)]).toEqual(['scheduled', T0 + 120 * MIN + 1440 * MIN]);
  });
  it('switched off in the same minute, before any run: not sent either', async () => {
    row(); await run(61);
    await say((await items())[0], 'stop'); flag(false);
    await run(120);
    expect([got(), theRow().status]).toEqual([[], 'cancelled']);
  });
  it('nobody answered, or the stops are not read: it goes, as with the switch off today', async () => {
    row(); await run(61); flag(false); await run(120);
    expect(got()).toEqual(['p1', 'p2', 'p3']);
    phones.length = 0; db.tables.scheduled_notifications = []; db.tables.app_settings = []; flag(true);
    row(); await run(61); await say((await items())[0], 'stop'); flag(false);
    fails = (q) => q.table === 'app_settings';
    await run(120);
    expect(got()).toEqual(['p1', 'p2', 'p3']);
  });
});

describe('who may answer', () => {
  it('the owner alone: another admin 403, nobody 401, and nothing is decided', async () => {
    await event(['p1']); await run(1);
    const [i] = await items();
    for (const [user, status] of [[{ isSuperUser: false, role: 'admin', name: 'x', email: 'x@example.test', athleteId: 'p3' }, 403], [null, 401]] as const) {
      session.user = user;
      expect((await say(i, 'approve')).status).toBe(status);
      expect((await list.GET(new Request('http://x.test'))).status).toBe(status);
    }
    session.user = { isSuperUser: true, name: 'the owner', email: SUPER_USER_EMAIL, athleteId: 'owner' };
    expect((await items())[0].state).toBe('waiting');
    expect((await say(i, 'maybe')).status).toBe(400);
    expect((await say({ id: '00000000-0000-4000-8000-000000000000', version: 'v' }, 'stop')).status).toBe(404);
  });
});

describe('the owner sees every word that goes out', () => {
  const S = import('@/lib/notifications/send-approval-run');
  const one = (o: object = {}) => notifyAthlete({ athleteId: 'p1', kind: 'event_new', url: '/e/1', copy: () => ({ title: 'ט', body: 'ב' }), ...o } as never);
  const held = async () => (await A.readHeld(db.client))[0].held;
  /** What the owner's phone got. */
  const pushed = async () => { const got: Array<Record<string, unknown>> = []; setPushDryRun((d) => { if (d.athleteId === 'owner') got.push(JSON.parse(d.body)); return { ok: true }; }); await run(1); return got[0]; };

  it('one short text in one language: the notification has the buttons (its id and its version)', async () => {
    await one();
    const p = await pushed();
    expect(p).toMatchObject({ approvalId: (await items())[0].id, version: (await items())[0].version });
    expect(String(p.body)).toContain('ט\nב');
  });
  it('a text that does not fit: no buttons, and the page has all of it', async () => {
    const body = 'מילה '.repeat(150).trim();
    await one({ copy: () => ({ title: 'ט', body }) });
    const p = await pushed();
    expect([p.approvalId, String(p.body).length]).toEqual([undefined, 600]);
    expect((await items())[0].text).toBe(body);
  });
  it('other words in English: no buttons, and they are in the answer', async () => {
    await one({ copy: (l: string) => (l === 'en' ? { title: 'T', body: 'B' } : { title: 'ט', body: 'ב' }) });
    expect((await pushed()).approvalId).toBeUndefined();
    expect((await items())[0]).toMatchObject({ title: 'ט', text: 'ב', titleEn: 'T', bodyEn: 'B', lockScreen: null, lockScreenEn: null });
  });
  it('other words on a locked phone: no buttons, in the answer, and part of the version', async () => {
    const lock = (body: string) => one({ pushCopy: () => ({ title: 'נעול', body }) });
    await lock('א');
    const first = (await held()).texts[0].hash;
    expect((await pushed()).approvalId).toBeUndefined();
    expect((await items())[0]).toMatchObject({ text: 'ב', lockScreen: 'נעול\nא', lockScreenEn: 'נעול\nא' });
    db.tables.app_settings = [];
    await lock('אחר');
    expect((await held()).texts[0].hash).not.toBe(first);
  });
  it('the same words on a locked phone are not a second text', async () => {
    await one({ pushCopy: () => ({ title: 'ט', body: 'ב' }) });
    expect((await pushed()).approvalId).toBeTruthy();
  });
  it('people picked when it is sent: the count is for now; a captured send is a fixed list', async () => {
    row(); await run(61);
    await one(); await run(62);
    const all = await items();
    expect(all.find((i) => i.dueAt)).toMatchObject({ countMayGrow: true });
    expect(all.find((i) => !i.dueAt)).toMatchObject({ countMayGrow: false });
    const { askOf } = await S;
    const h = (await A.readHeld(db.client)).find((r) => r.held.source === 'row')!.held;
    expect(askOf(h, 'he').copy.body).toContain('נכון לעכשיו');
  });
  it('a poll reminder has its English words', async () => {
    row({ kind: 'survey_reminder', title_he: 'שאלה', body_he: SURVEY_REMIND_BODY.he });
    await run(61);
    expect((await items())[0].bodyEn).toContain("haven't answered");
  });
});
