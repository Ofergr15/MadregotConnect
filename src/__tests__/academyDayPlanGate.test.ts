// Item 142, the academy: one workout, or a copied week, to many trainees is saved and on the watches at once, and what each would have been told waits for the
// owner's yes, as ONE question that names nobody's workout. The real route, senders, transport, minute job and approval over a Garmin and a
// database in memory; the phones are lib/push-dry-run. Made-up people, nothing leaves here.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { effortFromZone, toLibrarySteps } from '@/lib/academy/book-steps';
import { FakeGarminClient, NOW, dateOf, garmin, onAccount, watchWorld } from './helpers/watch-world';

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
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: 'coach' } }), visibleTraineeIds: async () => null }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => { throw new Error('no Stream in tests'); } }));
vi.mock('@/lib/stream/unread', () => ({ streamUnreadForAthlete: async () => 0, streamUnreadForAthletes: async () => new Map() }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => null }));
vi.mock('@/lib/cron/auth', async (orig) => ({ ...(await orig<object>()), cronAuthDenied: () => null }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/notifications/unified-flag', () => ({ unifiedSendersOn: async () => false }));

const { GET, POST } = await import('@/app/api/academy/day-plan/route');
const copy = await import('@/app/api/academy/copy-week/route');
const { claimTold } = await import('@/lib/plan-builder/week-told');
const { setPushDryRun } = await import('@/lib/push-dry-run');
const A = await import('@/lib/notifications/send-approval');
const cron = await import('@/app/api/cron/notifications/route');
const list = await import('@/app/api/admin/send-approvals/route');
const answer = await import('@/app/api/admin/send-approvals/[id]/route');

const OWNER = { isSuperUser: true, name: 'the owner', email: SUPER_USER_EMAIL, athleteId: 'owner' };
const NAME = 'טמפו בשקט', NEXT_WEEK = '2026-12-27', AHEAD = '2026-12-29', AHEAD_TOO = '2026-12-30';
const phones: string[] = [];
const at = (min: number) => { vi.setSystemTime(NOW.getTime() + min * 60_000); A.resetSendApprovalMemo(); };
const run = async (min: number) => { at(min); expect((await cron.GET(new Request('http://x.test/api/cron/notifications') as never)).status).toBe(200); };
const got = () => phones.filter((p) => p !== 'owner').sort();
const inbox = () => w.tables.scheduled_notifications.filter((r) => r.audience_type === 'athlete' && r.audience_id !== 'owner' && r.title_he);
const isTold = (r: Record<string, unknown>) => r.kind !== 'plan_told';
const told = () => inbox().filter(isTold).map((r) => `${r.audience_id} ${r.kind}`).sort();
const recorded = () => inbox().filter((r) => !isTold(r)).map((r) => r.audience_id).sort();
type Item = { id: string; version: string; state: string; title: string; text: string; titleEn: string; audience: { total: number; roles: object[] } };
const items = async (): Promise<Item[]> => { user = OWNER; return (await (await list.GET(new Request('http://x.test'))).json()).items; };
const say = async (i: Item, a: 'approve' | 'stop') => { user = OWNER; expect((await answer.POST(new Request('http://x.test', { method: 'POST', body: JSON.stringify({ answer: a, version: i.version }) }), { params: Promise.resolve({ id: i.id }) })).status).toBe(200); };
const flags = (...on: string[]) => { w.tables.feature_enablements = on.map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-01T00:00:00Z' })); A.resetSendApprovalMemo(); };
/** Breaks a table, for reading or for writing. */
const broken = (table: string, method?: string) => { const from = w.client.from.bind(w.client); w.client.from = ((t: string) => { const q = from(t) as Record<string, unknown>; if (t === table) { if (!method) throw new Error('down'); q[method] = () => { throw new Error('down'); }; } return q; }) as never; };
const send = async (recipients: string[], o: object = {}) => {
  const r = await POST(new Request('http://x/api/academy/day-plan', { method: 'POST', body: JSON.stringify({ date: dateOf(5), recipients, workout: { name: NAME, notes: null, steps: toLibrarySteps([{ kind: 'run', role: 'main', length: { measure: 'distance', value: 5000 }, effort: effortFromZone('easy') }]) }, ...o }) }));
  const j = await r.json();
  expect([r.status, j.error]).toEqual([200, undefined]);
  return (j.results as Array<{ athleteId: string; status: string; messageWaits?: boolean; messageLost?: boolean }>).map((x) => `${x.athleteId} ${x.status}${x.messageWaits ? ' waits' : ''}${x.messageLost ? ' lost' : ''}`).sort();
};
const three = (tail = '') => [`a sent${tail}`, `b sent${tail}`, `c saved${tail}`];
const theirs = ['a plan_pushed', 'b plan_pushed', 'c academy_plan_saved'];
const BOARD = '/dashboard/academy?open=2026-12-25', ON_WATCH = ['⌚ אימון יום שישי נשלח לשעון', `${NAME} · 30 דק׳`, BOARD];
/** What each of the three is told, whether the switch is on or off. */
const WORDS = [['a', ...ON_WATCH], ['b', ...ON_WATCH], ['c', '📋 אימון חדש בתוכנית שלך', 'לחיצה פותחת אותו בלוח.', BOARD]];
const words = () => inbox().map((r) => [r.audience_id, r.title_he, r.body_he, r.url]).sort();
const plans = () => w.tables.weekly_plans.map((p) => p.athlete_id).sort();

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
  flags('send_approval_gate');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(() => setPushDryRun(null));

/** The same on the commit before this one. */
describe('the switch off: as before', () => {
  beforeEach(() => flags());
  it('each hears at once in their own words, and nobody is asked', async () => {
    expect(await send(['a', 'b', 'c'])).toEqual(three());
    expect([told(), got()]).toEqual([theirs, ['a', 'b', 'c']]);
    expect(words()).toEqual(WORDS);
    await run(1);
    expect([await items(), got()]).toEqual([[], ['a', 'b', 'c']]);
    expect(w.tables.app_settings.filter((r) => String(r.key).startsWith('send_approval'))).toEqual([]);
  });
  it('a quiet send, a watch that fails, and a week ahead with saturday_plan_push', async () => {
    await send(['a', 'b', 'c'], { notifyAthletes: false }); expect(told()).toEqual([]);
    w.tables.weekly_plans.length = 0; garmin.fail = 'down'; expect(await send(['a', 'c'])).toEqual(['a failed', 'c saved']);
    expect(told()).toEqual(['a academy_plan_saved', 'c academy_plan_saved']);
    garmin.fail = null; flags('saturday_plan_push'); await claimTold(w.client as never, NEXT_WEEK, 'own', ['a'], 'x');
    await send(['a', 'b'], { date: AHEAD });
    expect([told(), recorded()]).toEqual([['a academy_plan_saved', 'b plan_pushed', 'c academy_plan_saved'], ['a', 'b']]);
  });
  it('GET says nothing of it', async () => {
    expect(await (await GET(new Request(`http://x/api?athleteId=a&date=${dateOf(5)}`))).json()).not.toHaveProperty('messageApproval');
  });
});

describe('the switch on, to more than one trainee', () => {
  it('saved and on the watches at once; one question, who and how many and nobody’s workout; after the yes each gets their own words, once', async () => {
    expect(await send(['a', 'b', 'c'])).toEqual(three(' waits'));
    expect([plans(), onAccount().length, told(), got()]).toEqual([['a', 'b', 'c'], 2, [], []]);
    await run(1); await run(2);
    const [i, ...more] = await items();
    expect(more).toEqual([]);
    expect(i).toMatchObject({ state: 'waiting', title: '🎓 אימון למתאמני האקדמיה', titleEn: '🎓 A workout for academy trainees', audience: { total: 3, roles: [{ key: 'academy', count: 3 }] } });
    expect(i.text).toContain('25.12');
    const asked = w.tables.scheduled_notifications.filter((r) => r.audience_id === 'owner');
    expect(asked).toHaveLength(1);
    expect(asked[0].body_he).toContain('3 אנשים');
    expect(JSON.stringify([i, asked])).not.toContain(NAME);
    await say(i, 'approve'); await run(3); await run(4);
    expect([told(), got()]).toEqual([theirs, ['a', 'b', 'c']]);
    expect(words()).toEqual(WORDS);
  });

  it.each([['stopped', true], ['not answered', false]])('%s: nobody is told', async (_n, stop) => {
    await send(['a', 'b', 'c']); await run(1);
    if (stop) await say((await items())[0], 'stop');
    await run(2); await run(70); await run(71);
    expect([told(), got(), onAccount().length]).toEqual([[], [], 2]);
  });

  it('two presses at once: one question, and nobody hears the same words twice', async () => {
    await Promise.all([send(['a', 'b', 'c']), send(['a', 'b', 'c'])]);
    expect(told()).toEqual([]);
    await run(1); await run(2);
    const all = await items();
    expect(all.map((i) => i.audience.total)).toEqual([3]);
    await say(all[0], 'approve'); await run(3); await run(4);
    expect(new Set(words().map(String)).size).toBe(words().length);
    expect(told().filter((x) => x.startsWith('c'))).toEqual(['c academy_plan_saved']);
  });

  it('pressed again: the others have the day already and are left out, so it is a send to one', async () => {
    await send(['a', 'b', 'c']);
    expect(await send(['a', 'b', 'c'])).toEqual(['a sent', 'b skipped', 'c skipped']);
    expect(told()).toEqual(['a plan_pushed']);
    await run(1); await run(2);
    expect((await items()).map((i) => i.audience.total)).toEqual([3]);
  });

  it('a watch that fails: saved, and its own words wait with the others', async () => {
    garmin.fail = 'down';
    expect(await send(['a', 'c'])).toEqual(['a failed waits', 'c saved waits']);
    await run(1); await say((await items())[0], 'approve'); await run(2);
    expect(told()).toEqual(['a academy_plan_saved', 'c academy_plan_saved']);
    expect(new Set(inbox().map((r) => r.body_he)).size).toBe(2);
  });

  it('a quiet send tells nobody and asks nobody', async () => {
    expect(await send(['a', 'b', 'c'], { notifyAthletes: false })).toEqual(three());
    await run(1);
    expect([told(), await items()]).toEqual([[], []]);
  });

  it('could not be written down: lost, said so, and not sent', async () => {
    broken('app_settings', 'insert');
    expect(await send(['a', 'b', 'c'])).toEqual(three(' lost'));
    expect([onAccount().length, told(), got()]).toEqual([2, [], []]);
  });

  it('the send breaks in the middle: whoever it reached is asked about', async () => {
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => { if (t === 'weekly_plans' && w.tables.weekly_plans.length === 2) throw new Error('down'); return from(t); }) as never;
    const r = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ date: dateOf(5), recipients: ['c', 'a', 'b'], workout: { name: NAME, steps: toLibrarySteps([{ kind: 'run', role: 'main', length: { measure: 'distance', value: 5000 }, effort: effortFromZone('easy') }]) } }) }));
    w.client.from = from as never;
    const kept = w.tables.app_settings.filter((x) => String(x.key).startsWith(A.BODY_PREFIX));
    expect([r.status === 500 || (await r.json()).results.some((x: { status: string }) => x.status === 'failed'), kept.length, told()]).toEqual([true, 1, []]);
    await run(1);
    expect((await items()).map((i) => i.state)).toEqual(['waiting']);
  });

  it('the switch is not read: saved and sent, silent, and kept until it is', async () => {
    const from = w.client.from.bind(w.client);
    broken('feature_enablements');
    expect(await send(['a', 'b', 'c'])).toEqual(three(' waits'));
    expect([onAccount().length, told(), got()]).toEqual([2, [], []]);
    expect((await (await GET(new Request(`http://x/api?athleteId=a&date=${dateOf(5)}`))).json()).messageApproval).toBe('unread');
    w.client.from = from as never;
    await run(2); await run(3);
    const all = await items();
    expect(all.map((i) => [i.state, i.audience.total])).toEqual([['waiting', 3]]);
    expect(all[0].text).not.toContain(NAME);
  });

  it('saturday_plan_push, a week ahead: whoever heard of it already is not told again, the rest are recorded once it is out', async () => {
    flags('send_approval_gate', 'saturday_plan_push');
    await claimTold(w.client as never, NEXT_WEEK, 'own', ['a'], 'x');
    expect(await send(['a', 'b', 'c'], { date: AHEAD })).toEqual(['a sent', 'b sent waits', 'c saved waits']);
    expect([recorded(), told()]).toEqual([['a'], []]);
    await run(1); at(3); await say((await items())[0], 'approve'); await run(4);
    expect([recorded(), told()]).toEqual([['a', 'b', 'c'], ['b plan_pushed', 'c academy_plan_saved']]);
  });

  it.each([['on a watch', 'b', 'sent'], ['with no watch', 'c', 'saved']])('saturday_plan_push, a day of next week waits, and then another day to one of them alone, %s: told once, by the yes', async (_n, id, status) => {
    flags('send_approval_gate', 'saturday_plan_push');
    await send(['b', 'c'], { date: AHEAD });
    expect(await send([id], { date: AHEAD_TOO })).toEqual([`${id} ${status}`]);
    expect([told(), recorded()]).toEqual([[], []]);
    await run(1); at(3); await say((await items())[0], 'approve'); await run(4);
    expect([told(), recorded()]).toEqual([['b plan_pushed', 'c academy_plan_saved'], ['b', 'c']]);
  });

  it('GET says that it needs an approval', async () => {
    expect((await (await GET(new Request(`http://x/api?athleteId=a&date=${dateOf(5)}`))).json()).messageApproval).toBe('needed');
  });
});

it.each([['on a watch', 'a', 'sent', 'plan_pushed'], ['with no watch', 'c', 'saved', 'academy_plan_saved']])('the switch on, to one trainee %s: told at once, as before', async (_n, id, status, kind) => {
  expect(await send([id])).toEqual([`${id} ${status}`]);
  await run(1);
  expect([told(), got(), await items()]).toEqual([[`${id} ${kind}`], [id], []]);
});

describe('partOfMany: a send that comes in parts', () => {
  it('a last part of one waits too, in the same question', async () => {
    expect([...await send(['a', 'b'], { partOfMany: true }), ...await send(['c'], { partOfMany: true })]).toEqual(three(' waits'));
    expect(told()).toEqual([]);
    await run(1); await run(2);
    const all = await items();
    expect(all.map((i) => i.audience.total)).toEqual([3]);
    await say(all[0], 'approve'); await run(3);
    expect(words()).toEqual(WORDS);
  });
  it('false, or the switch off: told at once', async () => {
    expect(await send(['a'], { partOfMany: false })).toEqual(['a sent']);
    flags(); expect(await send(['c'], { partOfMany: true })).toEqual(['c saved']);
    expect(told()).toEqual(['a plan_pushed', 'c academy_plan_saved']);
  });
  it('something else than true or false is refused, and nothing is saved', async () => {
    const r = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ date: dateOf(5), recipients: ['a'], workout: { name: NAME, steps: [{}] }, partOfMany: 'yes' }) }));
    expect([r.status, (await r.json()).reason, plans()]).toEqual([400, 'bad-part-of-many', []]);
  });
});

describe('a week copied to trainees', () => {
  /** From a's running week into the next one (and the one after). */
  const copyTo = async (recipients: string[], o: object = {}) => {
    const r = await copy.POST(new Request('http://x/api/academy/copy-week', { method: 'POST', body: JSON.stringify({ sourceAthleteId: 'a', sourceWeek: '2026-12-20', weeks: 1, recipients, mode: 'same', ...o }) }));
    const j = await r.json();
    expect([r.status, j.error]).toEqual([200, undefined]);
    return (j.results as Array<{ athleteId: string; weekStart: string; status: string; messageWaits?: boolean; messageLost?: boolean }>).map((x) => `${x.athleteId} ${x.weekStart.slice(5)} ${x.status}${x.messageWaits ? ' waits' : ''}${x.messageLost ? ' lost' : ''}`).sort();
  };
  const next = (tail = '') => [`a 12-27 sent${tail}`, `b 12-27 sent${tail}`, `c 12-27 saved${tail}`];
  const get = async () => (await copy.GET(new Request('http://x/api?athleteId=a&weekStart=2026-12-20'))).json();
  beforeEach(() => { w.plan('a', [2, 5], NAME); });

  /** The same on the commit before this one. */
  it('the switch off: each hears at once, and nobody is asked', async () => {
    flags();
    expect(await copyTo(['a', 'b', 'c'])).toEqual(next());
    expect([told(), got()]).toEqual([theirs, ['a', 'b', 'c']]);
    await run(1);
    expect([await items(), await get()]).toEqual([[], expect.not.objectContaining({ messageApproval: expect.anything() })]);
  });
  it('the switch on, to one: as before; the switch off, two weeks: a message for each on the watch, one for whoever has none', async () => {
    expect(await copyTo(['b'])).toEqual(['b 12-27 sent']);
    expect(told()).toEqual(['b plan_pushed']);
    flags(); w.tables.scheduled_notifications.length = 0; await copyTo(['a', 'c'], { weeks: 2 });
    expect(told()).toEqual(['a plan_pushed', 'a plan_pushed', 'c academy_plan_saved']);
  });

  it('the switch on, to many and two weeks: on the watches at once, one question, and after the yes the same messages', async () => {
    expect(await copyTo(['a', 'b', 'c'], { weeks: 2 })).toEqual(['a', 'b', 'c'].flatMap((x) => ['12-27', '01-03'].map((d) => `${x} ${d} ${x === 'c' ? 'saved' : 'sent'} waits`)).sort());
    expect([told(), got()]).toEqual([[], []]);
    expect((await get()).messageApproval).toBe('needed');
    await run(1); await run(2);
    const [i, ...more] = await items();
    expect([more, i.audience.total, i.title]).toEqual([[], 3, '🎓 תוכנית שבועית למתאמני האקדמיה']);
    expect(i.text).toContain('27.12, 3.1');
    expect(JSON.stringify(i)).not.toContain(NAME);
    await say(i, 'approve'); await run(3);
    const after = words();
    w.tables.scheduled_notifications.length = 0; w.tables.weekly_plans.length = 0; w.tables.workout_deliveries.length = 0; garmin.account.clear(); w.plan('a', [2, 5], NAME); flags();
    await copyTo(['a', 'b', 'c'], { weeks: 2 });
    expect(after).toEqual(words());
    expect(after).toHaveLength(5);
  });
  it('a part of one waits; not written down is lost; a week that is there already asks nothing', async () => {
    expect(await copyTo(['b'], { partOfMany: true })).toEqual(['b 12-27 sent waits']);
    expect(await copyTo(['b'], { partOfMany: true })).toEqual(['b 12-27 sent']);
    broken('app_settings', 'insert');
    expect(await copyTo(['a', 'c'])).toEqual(['a 12-27 sent lost', 'c 12-27 saved lost']);
    expect(told()).toEqual([]);
  });
  it('saturday_plan_push: whoever is asked about is recorded for each week once it is out', async () => {
    flags('send_approval_gate', 'saturday_plan_push');
    await claimTold(w.client as never, NEXT_WEEK, 'own', ['b'], 'x');
    expect(await copyTo(['a', 'b', 'c'])).toEqual(['a 12-27 sent waits', 'b 12-27 sent', 'c 12-27 saved waits']);
    expect(recorded()).toEqual(['b']);
    await run(1); at(3); await say((await items())[0], 'approve'); await run(4);
    expect(recorded()).toEqual(['a', 'b', 'c']);
  });
});
