// Item 156: one programme for the academy, published once. The real routes, the real week writer, the real watch sender and the owner's approval, over
// a Garmin and a database in memory. Made-up people, nothing leaves here.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, garmin, onAccount, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
let caller: Record<string, unknown>;
const later: Array<() => Promise<unknown>> = [];
vi.unmock('@/lib/notifications/send-approval-switch');
vi.mock('@anthropic-ai/sdk', async () => ({ default: (await import('./helpers/programme-model')).default }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: vi.fn(async () => {}) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: () => Promise<unknown>) => { if (typeof f === 'function') later.push(f); } }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/academy/watch-failed-alert', () => ({ alertAcademyWatchFailed: async () => {} }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller }), requireStaff: async () => null }));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => { throw new Error('no Stream in tests'); } }));
vi.mock('@/lib/stream/unread', () => ({ streamUnreadForAthlete: async () => 0, streamUnreadForAthletes: async () => new Map() }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/apns', async (orig) => ({ ...(await orig<object>()), apnsConfig: () => null }));

const route = await import('@/app/api/academy/programme/route');
const out = await import('@/app/api/academy/programme/publish/route');
const jobs = await import('@/app/api/plan-builder/parse-jobs/route');
const job = await import('@/app/api/plan-builder/parse-jobs/[id]/route');
const { setPushDryRun } = await import('@/lib/push-dry-run');
const A = await import('@/lib/notifications/send-approval');
const { weekVersionOf } = await import('@/lib/plan-builder/week-version');

const WEEK = '2026-12-27', URL_ = 'http://x.test/api/academy/programme';
const TEXT = 'רמה 4\nראשון 10 קל\nשלישי 8×800 ב־3:45\nרמה 5\nראשון 8 קל\nשלישי 6×800 ב־4:20\nרמה 10\nראשון 4 קל';
const MANAGER = { athleteId: 'boss', role: 'academy_manager', roles: ['academy_manager'], isStaff: true, isSuperUser: false };
const COACH = { athleteId: 'dan', role: 'academy_coach', roles: ['academy_coach'], isStaff: true, isSuperUser: false };
/* eslint-disable @typescript-eslint/no-explicit-any */
const ask = async (r: Promise<Response>) => { const x = await r; return { status: x.status, ...(await x.json()) } as any; };
const body = (method: string, b: object) => new Request(URL_, { method, body: JSON.stringify({ week: WEEK, ...b }) });
const get = () => ask(route.GET(new Request(`${URL_}?week=${WEEK}`)));
const post = (b: object = { text: TEXT }) => ask(route.POST(body('POST', b)));
const put = async (b: object) => ask(route.PUT(body('PUT', { rev: (await get()).rev, ...b })));
const publish = async (b: object = {}) => ask(out.POST(body('POST', { rev: (await get()).rev, send: true, notify: true, ...b })));
const run = async () => { for (const f of later.splice(0)) await f(); };
const level = (s: any, n: number) => s.levels.find((l: any) => l.level === n);
/** Read, every question answered with 90 seconds, both levels approved. */
const ready = async () => {
  await post(); await run();
  for (const n of [4, 5]) await put({ action: 'answer', level: n, answers: Object.fromEntries(level(await get(), n).questions.map((q: any) => [q.id, { seconds: 90 }])) });
  return put({ action: 'approve', levels: [4, 5] });
};
const flags = (...on: string[]) => { w.tables.feature_enablements = on.map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-01T00:00:00Z' })); A.resetSendApprovalMemo(); };
const plans = () => w.tables.weekly_plans.map((p) => p.athlete_id).sort();
const told = () => w.tables.scheduled_notifications.filter((r) => r.audience_type === 'athlete' && r.title_he && r.kind !== 'plan_told').map((r) => r.audience_id).sort();
const names = (l: any[]) => l.map((p) => p.id).sort();
/** The same text, read, answered and approved by two people, and the second one's list from before the first one's publish. */
const twoOfOneFile = async () => {
  const { publishProgramme } = await import('@/lib/academy/programme/publish');
  const { readDraft } = await import('@/lib/academy/programme/draft');
  const { loadScope } = await import('@/lib/academy/programme/people');
  await ready(); caller = COACH; await ready();
  const db = w.client as never, scope = await loadScope(db, COACH as never, WEEK), row = (await readDraft(db, 'dan', WEEK))!;
  return () => publishProgramme(db, COACH as never, WEEK, row, scope, { send: true, notify: true });
};
const out_ = (id: string, more: object) => Object.assign(w.tables.athletes.find((a) => a.id === id)!, more);
const week = (id: string, workouts: object[] = [{ dayOfWeek: 1, name: 'שלה', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target' }] }]) =>
  w.tables.weekly_plans.push({ id: `p-${id}`, coach_id: w.tables.athletes[0].coach_id, athlete_id: id, week_start_date: WEEK, parsed_workouts: { workouts }, status: 'pushed', created_at: '2026-12-20T00:00:00Z' });
/** The next `n` calls of `method` on a table fail. */
const breaks = (table: string, method: string, when: (n: number, first: unknown) => boolean) => {
  const from = w.client.from.bind(w.client); let n = 0;
  w.client.from = ((t: string) => { const q = from(t) as any; if (t === table) { const was = q[method].bind(q); q[method] = (...a: unknown[]) => { n += 1; if (when(n, a[0])) throw new Error('down'); return was(...a); }; } return q; }) as never;
  return () => { w.client.from = from as never; };
};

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
  t('a', 'b5', 'dan'); t('b', 'b5', 'dan'); t('c', 'b4', 'dan', { garmin_auth: null });
  t('d', 'b9', 'dan'); t('own', 'b5', 'dan'); t('net', 'b5', 'dan', { academy_track: 'online' }); t('none', null, 'dan');
  t('other', 'b5', 'guy');
  for (const id of ['dan', 'guy', 'boss', 'guest']) w.runner(id, { is_academy: false, garmin_auth: null, group_id: null, role: 'academy_coach' });
  week('own');
  flags('academy_one_programme');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(() => setPushDryRun(null));

it('the switch off: every route answers feature_off, and nothing is written', async () => {
  flags();
  expect([await get(), await post(), await ask(route.PUT(body('PUT', { rev: 1 }))), await ask(route.DELETE(new Request(`${URL_}?week=${WEEK}&rev=1`))), await ask(out.POST(body('POST', { rev: 1, send: true, notify: true })))]
    .map((r) => [r.status, r.code])).toEqual(Array(5).fill([404, 'feature_off']));
  expect([w.tables.plan_parse_jobs, later]).toEqual([[], []]);
});

describe('before the publish', () => {
  it('everybody is in one group, with why, and a level of nobody\'s plan is asked about', async () => {
    expect(await post()).toMatchObject({ status: 202, state: 'reading' });
    await run();
    const s = await get();
    expect(s).toMatchObject({ state: 'draft', scope: 'all', trainees: 8, canPublish: false, blocked: [{ code: 'not_approved', levels: [4, 5] }], counts: { gets: 4, notGetting: 4, approved: 0, toApprove: 2 }, publication: null });
    expect(s.levels.map((l: any) => [l.level, l.name, l.state, names(l.gets), names(l.ownWeek)])).toEqual([[4, 'רמה 4', 'to_check', ['c'], []], [5, 'רמה 5', 'to_check', ['a', 'b', 'other'], ['own']], [9, 'רמה 9', 'none', [], []]]);
    expect([4, 5].map((n) => level(s, n).gets.map((p: any) => p.watch))).toEqual([[false], [true, true, true]]);
    expect(Object.fromEntries(Object.entries(s.notGetting).map(([k, v]) => [k, names(v as any[])]))).toEqual({ ownWeek: ['own'], levelWithoutPlan: ['d'], noLevel: ['none'], online: ['net'], away: [] });
    expect(s.unknownLevels).toMatchObject([{ name: '10', placedIn: null }]);
    expect(level(s, 5).marks.map((m: any) => m.kind)).toEqual(['warmup', 'cooldown']);
    expect([plans(), told(), onAccount()]).toEqual([['own'], [], []]);
  });

  it('a coach has only their own trainees, and a draft of their own', async () => {
    await ready();
    caller = COACH;
    expect(await get()).toMatchObject({ state: 'none', scope: 'mine', trainees: 7 });
    caller = { ...COACH, athleteId: 'guest' };
    expect(await get()).toMatchObject({ status: 403, code: 'no_trainees' });
  });

  it('nothing is approved with an open question, nothing is published that is not approved', async () => {
    await post(); await run();
    expect(await put({ action: 'approve', levels: [4, 5] })).toMatchObject({ status: 409, code: 'answers_missing', levels: [{ level: 4 }, { level: 5 }] });
    expect(await publish()).toMatchObject({ status: 409, code: 'not_ready', blocked: [{ code: 'not_approved' }] });
    expect(plans()).toEqual(['own']);
  });

  it('a change takes the approval off; an older screen is refused', async () => {
    const s = await ready();
    expect(s).toMatchObject({ canPublish: true, blocked: [], counts: { approved: 2 } });
    const id = level(s, 4).questions[0].id;
    expect(level(await put({ action: 'answer', level: 4, answers: { [id]: { none: true } } }), 4).state).toBe('to_check');
    expect(await ask(route.PUT(body('PUT', { rev: s.rev, action: 'leave_out', level: 5 })))).toMatchObject({ status: 409, code: 'rev_changed', state: { state: 'draft' } });
  });

  it('take from another level, place an unknown one, leave one out', async () => {
    await post(); await run();
    expect(level(await put({ action: 'take_from', level: 9, from: 5 }), 9)).toMatchObject({ takenFrom: 5, state: 'to_check', sameAs: [5], gets: [{ id: 'd' }] });
    expect(await put({ action: 'place', id: 'u1', level: 9 })).toMatchObject({ status: 409, code: 'level_has_plan' });
    const s = await put({ action: 'place', id: 'u1', level: 9, replace: true });
    expect([level(s, 9).km, level(s, 9).takenFrom, s.unknownLevels[0].placedIn]).toEqual([4, null, 9]);
    expect(level(await put({ action: 'leave_out', level: 9 }), 9)).toMatchObject({ state: 'left_out', workouts: [] });
  });

  it('the group workouts start marked on the group days, the coach changes one, and the approval stays', async () => {
    const on = async (n = 4) => level(await get(), n).workouts.map((x: any) => [x.dayOfWeek, x.important]);
    await ready();
    expect(await on()).toEqual([[0, false], [2, true]]);
    const s = await put({ action: 'mark', level: 4, dayOfWeek: 0, partIndex: 1, on: true });
    expect([s.status, level(s, 4).state, await on(), await on(5)]).toEqual([200, 'approved', [[0, true], [2, true]], [[0, false], [2, true]]]);
    for (const [b, code] of [[{ level: 4, dayOfWeek: 1, partIndex: 1, on: true }, 'bad_body'], [{ level: 4, dayOfWeek: 0, partIndex: 1 }, 'bad_body'], [{ level: 9, dayOfWeek: 0, partIndex: 1, on: true }, 'bad_level']] as const)
      expect(await put({ action: 'mark', ...b })).toMatchObject({ status: 400, code });
    // The whole week from the editor: the switch as it was sent, a new workout as its day is, and the questions of an untouched day stay.
    const sent = level(await get(), 4).workouts.map((x: any) => ({ ...x, important: false }));
    const e = await put({ action: 'edit', level: 4, workouts: [...sent, { dayOfWeek: 5, name: 'קל', steps: sent[0].steps }, { dayOfWeek: 6, name: 'קל', steps: sent[0].steps }] });
    expect([await on(), level(e, 4).questions.length > 0]).toEqual([[[0, false], [2, false], [5, true], [6, false]], true]);
  });

  it('the marks go out with the week, by the days the club set, and a level that is out is not marked any more', async () => {
    w.tables.app_settings.push({ key: 'reminder_config', value: JSON.stringify({ teamDays: [0] }) });
    await ready();
    expect((await publish({ levels: [5] })).status).toBe(200);
    const mine = w.tables.weekly_plans.find((p) => p.athlete_id === 'a')!.parsed_workouts.workouts;
    expect(mine.filter((x: any) => x.important).every((x: any) => x.dayOfWeek === 0)).toBe(true);
    expect(mine.every((x: any) => typeof x.important === 'boolean')).toBe(true);
    expect(await put({ action: 'mark', level: 5, dayOfWeek: 2, partIndex: 1, on: true })).toMatchObject({ status: 409, code: 'already_published' });
  });

  it('start over asks first, and deletes nothing', async () => {
    await ready();
    expect(await post()).toMatchObject({ status: 409, code: 'draft_exists', state: { counts: { approved: 2 } } });
    expect(await post({ text: TEXT, replace: true })).toMatchObject({ status: 202 });
    expect(w.tables.plan_parse_jobs.map((r) => r.status)).toEqual(['cancelled', 'running']);
  });

  it('a reading that failed says why; a cut one ends', async () => {
    await post({ text: 'ראשון 10 קל' }); await run();
    expect(await get()).toMatchObject({ state: 'failed', error: { code: 'no_levels' }, source: { text: 'ראשון 10 קל' } });
    await post(); vi.setSystemTime(NOW.getTime() + 7 * 60_000);
    expect(await get()).toMatchObject({ state: 'failed', error: { code: 'parse_timeout' } });
  });

  it('it is not listed or opened as a reading of the club\'s week', async () => {
    await ready();
    expect((await ask(jobs.GET(new Request(`http://x.test?week=${WEEK}`) as never))).jobs).toEqual([]);
    expect((await job.GET(new Request('http://x.test') as never, { params: Promise.resolve({ id: String(w.tables.plan_parse_jobs[0].id) }) })).status).toBe(404);
  });

  it.each(['athletes', 'weekly_plans', 'weekly_plan_versions', 'academy_bands'])('%s not read: said, and never "nobody"', async (table) => {
    await ready();
    const mend = breaks(table, 'select', (_n, columns) => table !== 'athletes' || String(columns).includes('academy_track'));
    const r = await ask(out.POST(body('POST', { rev: 6, send: true, notify: true })));
    mend();
    expect([r.status, r.code]).toEqual([503, 'not_read']);
    expect(plans()).toEqual(['own']);
  });
});

describe('the publish', () => {
  it('each gets their level\'s plan and its written pace, once; nobody else is touched', async () => {
    await ready();
    const s = await publish();
    expect(s).toMatchObject({ status: 200, state: 'published', canPublish: false, publication: { of: 4, missing: [], watches: { sent: 3, noWatch: 1 }, messages: { sent: 4 } }, counts: { gets: 4, notGetting: 4 } });
    expect(plans()).toEqual(['a', 'b', 'c', 'other', 'own']);
    expect(told()).toEqual(['a', 'b', 'c', 'other']);
    const paces = (id: string) => JSON.stringify(w.tables.weekly_plans.find((p) => p.athlete_id === id)!.parsed_workouts).match(/(?<="targetPaceMinPerKm":)\d+/g);
    expect([new Set(paces('a')), new Set(paces('c'))]).toEqual([new Set(['260']), new Set(['225'])]);
    expect(onAccount()).toHaveLength(6);
  });

  it('pressing again writes, sends and tells nothing', async () => {
    await ready(); await publish();
    const before = [garmin.creates, told().length, JSON.stringify(w.tables.weekly_plans)];
    expect(await publish()).toMatchObject({ status: 200, state: 'published', publication: { of: 4 } });
    expect([garmin.creates, told().length, JSON.stringify(w.tables.weekly_plans)]).toEqual(before);
    expect(await put({ action: 'leave_out', level: 5 })).toMatchObject({ status: 409, code: 'already_published' });
    expect(await post({ text: TEXT, replace: true })).toMatchObject({ status: 409, code: 'already_published' });
  });

  it('a coach reaches only their own', async () => {
    caller = COACH;
    await ready();
    expect(names((await publish()).publication.got)).toEqual(['a', 'b', 'c']);
    expect(plans()).toEqual(['a', 'b', 'c', 'own']);
    // The other coach's: a shared trainee would have a week of their own by now.
    caller = { ...COACH, athleteId: 'guy' };
    expect(await get()).toMatchObject({ state: 'none', trainees: 1 });
  });

  it('it stops half way: by name who got it and who did not; the next press finishes and nobody is told twice', async () => {
    await ready();
    w.tables.plan_edit_locks.push({ week_start: WEEK, athlete_id: 'b', editor_id: 'guy', editor_name: 'Guy', heartbeat_at: NOW.toISOString() });
    const mend = breaks('weekly_plans', 'insert', (n) => n === 1);
    const s = await publish();
    mend();
    expect(s.state).toBe('partly_published');
    expect(s.publication.of).toBe(4);
    expect(s.publication.missing.map((m: any) => m.reason).sort()).toEqual(['being_edited', 'save_failed']);
    expect([...names(s.publication.got), ...names(s.publication.missing)].sort()).toEqual(['a', 'b', 'c', 'other']);
    expect(told()).toEqual(names(s.publication.got));
    w.tables.plan_edit_locks.length = 0;
    expect(await publish()).toMatchObject({ state: 'published', publication: { of: 4, missing: [] } });
    expect(told()).toEqual(['a', 'b', 'c', 'other']);
    expect(garmin.creates).toBe(6);
  });

  it('the server dies after the weeks were saved: the next press knows them, sends and tells once', async () => {
    await ready();
    const row = w.tables.plan_parse_jobs[0], s = await publish({ send: false, notify: false });
    expect(s.publication.watches.notAsked).toBe(4);
    // What the row said when the first week was about to be saved.
    for (const g of Object.values(row.result.publication.people) as any[]) { delete g.saved; delete g.watch; delete g.message; g.reason = 'no_time'; }
    row.result.publication.claimedAt = NOW.toISOString();
    expect(await publish()).toMatchObject({ status: 409, code: 'publishing' });
    expect((await get()).state).toBe('publishing');
    vi.setSystemTime(NOW.getTime() + 6 * 60_000);
    const written = JSON.stringify(w.tables.weekly_plans.map((p) => p.id));
    expect(await publish()).toMatchObject({ state: 'published', publication: { of: 4, missing: [], watches: { sent: 3 }, messages: { sent: 4 } } });
    expect(JSON.stringify(w.tables.weekly_plans.map((p) => p.id))).toBe(written);
    expect(told()).toEqual(['a', 'b', 'c', 'other']);
  });

  it('it dies while the messages go out: they are not sent again, and that is said', async () => {
    await ready(); await publish({ send: false, notify: false });
    const pub = w.tables.plan_parse_jobs[0].result.publication;
    for (const g of Object.values(pub.people) as any[]) g.message = 'sending';
    expect(await publish()).toMatchObject({ publication: { messages: { unknown: 4, sent: 0 } } });
    expect(told()).toEqual([]);
  });

  it('two presses at the same moment: one of them goes', async () => {
    await ready();
    const { rev } = await get();
    const both = await Promise.all([1, 2].map(() => ask(out.POST(body('POST', { rev, send: true, notify: true })))));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect([told(), garmin.creates]).toEqual([['a', 'b', 'c', 'other'], 6]);
  });

  it('a week that appears meanwhile is not written over', async () => {
    await ready();
    const { publishProgramme } = await import('@/lib/academy/programme/publish');
    const { readDraft } = await import('@/lib/academy/programme/draft');
    const { loadScope } = await import('@/lib/academy/programme/people');
    const db = w.client as never, scope = await loadScope(db, MANAGER as never, WEEK), row = (await readDraft(db, 'boss', WEEK))!;
    week('a');
    const mine = weekVersionOf(w.tables.weekly_plans.at(-1)!.parsed_workouts.workouts);
    const done = await publishProgramme(db, MANAGER as never, WEEK, row, scope, { send: true, notify: true });
    expect(done.row.result.publication!.people.a).toMatchObject({ reason: 'week_changed' });
    expect(weekVersionOf(w.tables.weekly_plans.find((p) => p.athlete_id === 'a')!.parsed_workouts.workouts)).toBe(mine);
    expect(told()).not.toContain('a');
  });

  it('a coach\'s draft or a timed week of a trainee is a week of their own', async () => {
    w.tables.weekly_plan_versions.push({ id: 'v', week_start: WEEK, athlete_id: 'a', state: 'scheduled', version: 1, body: { workouts: [] } });
    await ready(); await publish();
    expect(plans()).not.toContain('a');
    expect(w.tables.weekly_plan_versions.find((v) => v.id === 'v')!.state).toBe('scheduled');
  });

  it('a watch that fails: the week is theirs, they are told once, and the next press tries the watch alone', async () => {
    await ready();
    garmin.fail = 'down';
    expect(await publish()).toMatchObject({ state: 'published', canPublish: true, publication: { missing: [], watches: { failed: 3 }, messages: { sent: 4 } } });
    garmin.fail = null;
    expect(await publish()).toMatchObject({ canPublish: false, publication: { watches: { sent: 3 } } });
    expect(told()).toEqual(['a', 'b', 'c', 'other']);
  });

  it('while the owner approves group messages: the weeks are out, and one question waits', async () => {
    flags('academy_one_programme', 'send_approval_gate');
    await ready();
    expect((await get()).messageApproval).toBe('needed');
    expect(await publish()).toMatchObject({ state: 'published', publication: { watches: { sent: 3 }, messages: { waits: 4, sent: 0 } } });
    expect(told()).toEqual([]);
    expect((await A.readHeld(w.client as never)).filter((h) => h.held.state === 'waiting')).toHaveLength(1);
    await publish();
    expect((await A.readHeld(w.client as never)).filter((h) => h.held.state === 'waiting')).toHaveLength(1);
  });

  it('no time: whoever was not reached is named, and nobody of them was written', async () => {
    await ready();
    // The clock jumps when the publish is claimed.
    const mend = breaks('plan_parse_jobs', 'update', (n) => { if (n === 1) vi.setSystemTime(Date.now() + 50_000); return false; });
    const s = await publish();
    mend();
    expect(s.publication.missing.map((m: any) => m.reason)).toEqual(Array(4).fill('no_time'));
    expect([plans(), told()]).toEqual([['own'], []]);
    expect(await publish()).toMatchObject({ state: 'published', publication: { missing: [], messages: { sent: 4 } } });
    expect(told()).toEqual(['a', 'b', 'c', 'other']);
  });

  it('one file, published by two people at one moment: a shared trainee has one week and is told once', async () => {
    const second = await twoOfOneFile();
    caller = MANAGER;
    expect(await publish()).toMatchObject({ publication: { of: 4, missing: [] } });
    const creates = garmin.creates;
    const { row } = await second();
    for (const id of ['a', 'b', 'c']) expect(row.result.publication!.people[id]).toMatchObject({ reason: 'week_changed' });
    expect([told(), garmin.creates]).toEqual([['a', 'b', 'c', 'other'], creates]);
    // And later: the same days are not taken for a save of this draft.
    caller = COACH;
    const s = await get();
    expect([names(s.publication.got), names(s.notGetting.ownWeek), s.canPublish]).toEqual([[], ['a', 'b', 'c', 'own'], false]);
    await publish();
    expect(told()).toEqual(['a', 'b', 'c', 'other']);
  });

  it('cut before its save, and somebody else gave them the same days: it is not this draft\'s week', async () => {
    await twoOfOneFile();
    caller = MANAGER; await publish();
    const mine = w.tables.plan_parse_jobs.find((r) => r.created_by === 'dan')!, theirs = w.tables.plan_parse_jobs.find((r) => r.created_by === 'boss')!;
    mine.result.publication = { claimedAt: null, people: { a: { level: 5, reason: 'no_time', version: theirs.result.publication.people.a.version } } };
    caller = COACH;
    expect((await get()).publication).toMatchObject({ got: [], missing: [{ id: 'a', reason: 'no_time' }] });
  });

  it('a week that was taken back is none: they get this one, once, and its text stays; which draft wrote it is shown to nobody', async () => {
    await ready();
    week('a');
    const row = w.tables.weekly_plans.at(-1)!;
    row.original_input = 'what the coach pasted';
    row.status = 'draft';
    w.tables.weekly_plan_versions.push({ id: 'v', plan_id: row.id, week_start: WEEK, athlete_id: 'a', state: 'unpublished', version: 1, body: row.parsed_workouts, source: { takenBackAt: '2026-12-21T00:00:00Z', takenBackWeek: weekVersionOf(row.parsed_workouts.workouts) } });
    expect(names((await publish()).publication.got)).toEqual(['a', 'b', 'c', 'other']);
    expect(told()).toEqual(['a', 'b', 'c', 'other']);
    const history = await import('@/app/api/plans/history/route');
    const shown = async (id: string) => {
      const plan = w.tables.weekly_plans.find((p) => p.athlete_id === id)!;
      expect(plan.original_input).toContain(w.tables.plan_parse_jobs[0].id);
      return (await ask(history.GET(new Request(`http://x.test?planId=${plan.id}`) as never))).plan.original_input;
    };
    expect([await shown('a'), await shown('b')]).toEqual(['what the coach pasted', '[built in-app]']);
  });

  describe('who is away', () => {
    const trip = (from: string, until: string | null) => ({ availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'mild_illness', from, until }) });
    it.each([
      ['injured', { availability: 'injured' }], ['paused with no days', { availability: 'paused' }],
      ['a break that is on', trip('2026-12-20', null)], ['a break later this week', trip('2027-01-02', '2027-01-05')], ['a break that ends on its first day', trip('2026-12-20', '2026-12-27')],
    ])('%s: no week, no watch, no message, and said without why', async (_n, more) => {
      out_('a', more);
      const s = await ready();
      expect([s.notGetting.away, names(level(s, 5).gets), s.counts]).toMatchObject([[{ id: 'a', level: 5 }], ['b', 'other'], { gets: 3, notGetting: 5 }]);
      expect(Object.keys(s.notGetting.away[0]).sort()).toEqual(['id', 'level', 'name']);
      expect(JSON.stringify(s)).not.toMatch(/injured|paused|illness/);
      expect(await publish()).toMatchObject({ state: 'published', canPublish: false, publication: { of: 3 } });
      expect([plans(), told()]).toEqual([['b', 'c', 'other', 'own'], ['b', 'c', 'other']]);
      expect(garmin.creates).toBe(4);
    });

    it('a break that is over, ends before this week or begins after it, is none; one who is back gets it with the next press', async () => {
      out_('a', trip('2026-12-01', '2026-12-10')); out_('other', trip('2026-12-20', '2026-12-26')); out_('b', trip('2027-01-03', '2027-01-09')); out_('c', { availability: 'injured' });
      await ready();
      expect(names((await publish()).publication.got)).toEqual(['a', 'b', 'other']);
      out_('c', { availability: 'active' });
      expect(await get()).toMatchObject({ canPublish: true, notGetting: { away: [] } });
      await publish();
      expect(told()).toEqual(['a', 'b', 'c', 'other']);
    });

    it('away since they got the week: their watch is not tried again', async () => {
      await ready();
      garmin.fail = 'down'; await publish(); garmin.fail = null;
      for (const id of ['a', 'b', 'other']) out_(id, { availability: 'injured' });
      expect(await get()).toMatchObject({ state: 'published', canPublish: false });
      const before = garmin.creates;
      await publish();
      expect([garmin.creates, told()]).toEqual([before, ['a', 'b', 'c', 'other']]);
    });

    it('not read: nothing is published', async () => {
      const s = await ready();
      const mend = breaks('athletes', 'select', (_n, columns) => String(columns).startsWith('id, availability'));
      const r = await ask(out.POST(body('POST', { rev: s.rev, send: true, notify: true })));
      mend();
      expect([r.status, r.code, plans(), told()]).toEqual([503, 'not_read', ['own'], []]);
    });
  });

  describe('one level at a time', () => {
    const of = (s: any) => s.levels.map((l: any) => [l.level, l.out, l.canPublish]);

    it('only that level is written, sent and told; the next one goes after it, and the first is not touched again', async () => {
      expect(of(await ready())).toEqual([[4, false, true], [5, false, true], [9, false, false]]);
      const s = await publish({ levels: [5] });
      expect([names(s.publication.got), of(s)]).toEqual([['a', 'b', 'other'], [[4, false, true], [5, true, false], [9, false, false]]]);
      expect([plans(), told(), garmin.creates]).toEqual([['a', 'b', 'other', 'own'], ['a', 'b', 'other'], 6]);
      expect(of(await publish({ levels: [4] }))).toEqual([[4, true, false], [5, true, false], [9, false, false]]);
      expect([plans(), told(), garmin.creates]).toEqual([['a', 'b', 'c', 'other', 'own'], ['a', 'b', 'c', 'other'], 6]);
    });

    it('a level that is not approved holds up only itself, and can still be changed after another is out', async () => {
      await ready();
      await put({ action: 'answer', level: 4, answers: { [level(await get(), 4).questions[0].id]: { seconds: 60 } } });
      expect(await publish({ levels: [4] })).toMatchObject({ status: 409, code: 'not_ready', blocked: [{ code: 'not_approved', levels: [4] }] });
      expect(await publish({ levels: [5] })).toMatchObject({ status: 200 });
      expect(await put({ action: 'leave_out', level: 5 })).toMatchObject({ status: 409, code: 'already_published' });
      expect(level(await put({ action: 'approve', levels: [4] }), 4)).toMatchObject({ state: 'approved', out: false, canPublish: true });
      expect(names((await publish({ levels: [4] })).publication.got)).toEqual(['a', 'b', 'c', 'other']);
    });

    it('a watch that failed on another level is not tried again', async () => {
      await ready();
      garmin.fail = 'down'; await publish({ levels: [5] }); garmin.fail = null;
      const before = garmin.creates;
      expect(of(await publish({ levels: [4] }))).toEqual([[4, true, false], [5, true, true], [9, false, false]]);
      expect(garmin.creates).toBe(before);
      expect(await publish({ levels: [5] })).toMatchObject({ publication: { watches: { sent: 3, failed: 0 } } });
      expect(told()).toEqual(['a', 'b', 'c', 'other']);
    });

    it('while the owner approves group messages each level is a question of its own', async () => {
      flags('academy_one_programme', 'send_approval_gate');
      await ready();
      await publish({ levels: [5] }); await publish({ levels: [4] });
      const waiting = (await A.readHeld(w.client as never)).filter((h) => h.held.state === 'waiting');
      expect(waiting).toHaveLength(2);
      expect((await get()).publication.messages).toMatchObject({ waits: 4, lost: 0 });
    });

    it.each([[[]], [['5']], [5], [null], [[77]], [[5, 77]]])('%j is refused, and never read as all of them', async (levels) => {
      await ready();
      expect(await publish({ levels })).toMatchObject({ status: 400, code: 'bad_level' });
      expect([plans(), told()]).toEqual([['own'], []]);
    });

    it('a level with nobody on it', async () => {
      await ready();
      expect(await publish({ levels: [9] })).toMatchObject({ status: 409, code: 'not_ready', blocked: [{ code: 'nobody' }] });
    });
  });

  it('without the watches and without a message', async () => {
    await ready();
    expect(await publish({ send: false, notify: false })).toMatchObject({ state: 'published', publication: { watches: { notAsked: 4 }, messages: { notAsked: 4 } } });
    expect([onAccount(), told()]).toEqual([[], []]);
    expect(await ask(out.POST(body('POST', { rev: 1, send: true })))).toMatchObject({ status: 400, code: 'bad_body' });
  });
});
