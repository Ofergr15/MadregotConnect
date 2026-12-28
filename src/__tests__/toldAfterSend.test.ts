import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * Items 142 and 153 together: a runner counts as told of the week only once the message went out. While it waits for the owner nobody else tells
 * them; after a no, or no answer, Saturday does. The real publish, clock and approvals over the memory database; the phones are fakes. Made-up people.
 */
let db: ReturnType<typeof createMemoryDb>;
let fails: (q: { table: string; op: string; filters: string[] }) => boolean = () => false;
const h = vi.hoisted(() => ({ watch: [] as string[], said: [] as string[], notes: [] as Array<{ athleteId: string; copy: (l: string) => { title: string; body: string } }>, youth: { ids: new Set<string>(), failed: false }, /** No longer so. */ gone: [] as string[], down: false }));
vi.unmock('@/lib/notifications/send-approval-switch');
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
/** The watch, with the real question before its message (lib/garmin/push-week.ts). */
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { athlete: { id: string; is_academy?: boolean }; notify?: boolean; weekStartDate: string; planId: string | null }) => {
  h.watch.push(o.athlete.id);
  const { mayTellOf } = await import('@/lib/plan-builder/week-told');
  if (o.notify !== false && await mayTellOf(db.client, o.weekStartDate, o.athlete.id, 'watch', { today: '2026-12-25', news: false, plan: { planId: o.planId, academy: o.athlete.is_academy } })) h.said.push(o.athlete.id);
  return { status: 'success' };
} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
/** The gate as lib/push.ts has it. */
const send = vi.hoisted(() => async (n: { kind: string; url: string; athleteId: string; copy: (l: string) => { title: string; body: string }; tells?: object }) => {
  const G = await import('@/lib/notifications/send-approval');
  const name = await G.heldAs([n.kind]);
  if (name) await G.holdParts(name, n.url, [{ t: 'one', o: { athleteId: n.athleteId, kind: n.kind, url: n.url, tells: n.tells }, he: n.copy('he'), en: n.copy('en') }], [{ ...n.copy('he'), ids: [n.athleteId] }]);
  else h.notes.push(n);
  return {};
});
vi.mock('@/lib/push', () => ({ notifyAthlete: send, notifyAthletes: async (l: never[]) => { if (h.down) throw new (await import('@/lib/notifications/people-not-read')).PeopleNotRead('devices'); for (const n of l) await send(n); return []; } }));
vi.mock('@/lib/notifications/send-approval-still', () => ({ stillSo: async (_db: unknown, l: Array<{ athleteId: string }>) => l.map((x) => !h.gone.includes(x.athleteId)) }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => undefined }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => undefined }));
vi.mock('@/lib/youth/world', async (real) => ({ ...(await real<object>()), youthAthleteIds: async () => h.youth }));

const S = await import('@/lib/plan-builder/server');
const { claimApproved, claimTold, mayTellOf } = await import('@/lib/plan-builder/week-told');
const { countedNow, runPlanTelling } = await import('@/lib/plan-builder/week-told-clock');
const A = await import('@/lib/notifications/send-approval');
const { itemsOf, runSendApprovals } = await import('@/lib/notifications/send-approval-run');

const W = '2026-12-27'; // the coming week; its Saturday is 26.12, Israel = UTC+2
const plan = (name = 'טמפו') => ({ workouts: [{ dayOfWeek: 2, name, distanceMinKm: 10, distanceMaxKm: 10, steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'no_target' }] }] }) as never;
const publish = async (who: string | null, o: object = {}) => S.publishVersion(db.client, await S.saveDraft(db.client, W, plan(), 'coach', who), S.defaultOpts({ push: false, announce: 'hour', ...o }), 'coach');
const told = () => h.notes.map((n) => n.athleteId).sort();
const items = async () => itemsOf(await countedNow(db.client, await A.readHeld(db.client)));
const answer = async (i: { id: string; version: string }, a: 'approve' | 'stop' = 'approve') => A.decideHeld(db.client, { id: i.id, answer: a, version: i.version, by: 'the owner', byId: 'owner' });
const flags = (...on: string[]) => { db.tables.feature_enablements = on.map((feature) => ({ feature, scope_type: 'club', scope_id: '*', enabled: true })); };
const runner = (id: string, o: object = {}) => db.tables.athletes.push({ id, name: `name-${id}`, status: 'active', approved: true, role: 'runner', garmin_auth: null, is_academy: false, group_id: null, notification_prefs: {}, availability: 'active', ...o });
const trainees = Array.from({ length: 40 }, (_, n) => `t${n}`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T14:20:00Z') });
  h.notes.length = 0; h.watch.length = 0; h.said.length = 0; h.gone = []; h.down = false; h.youth = { ids: new Set(), failed: false }; fails = () => false;
  db = createMemoryDb({
    schema: {
      weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at'],
      plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
      athletes: ['id', 'name', 'email', 'status', 'approved', 'role', 'extra_roles', 'is_super_user', 'garmin_auth', 'is_academy', 'is_youth', 'academy_track', 'academy_intake', 'group_id', 'notification_prefs', 'is_test_account', 'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason', 'removed_at'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      scheduled_notifications: ['id', 'kind', 'title_he', 'title_en', 'body_he', 'url', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'created_at'],
      workout_deliveries: ['id', 'plan_id'], activity_plan_matches: ['weekly_plan_id', 'workout_key'], app_settings: ['key', 'value', 'updated_at'],
    },
    unique: { scheduled_notifications: [['id']], app_settings: [['key']] },
    fail: (q) => (fails(q) ? { code: '57014', message: 'timeout' } : null),
  });
  db.client.rpc = async () => ({ data: true, error: null });
  db.client.storage = { from: () => ({ list: async () => ({ data: [], error: null }) }) };
  [[1, 'SUB 2:30'], [2, 'SUB 2:35'], [3, 'SUB 2:45']].forEach(([n, goal]) => db.tables.groups.push({ id: `g${n}`, coach_id: COACH_ID, name: `קבוצה ${n}`, pace_profile: { marathonGoal: goal }, created_at: `2026-01-0${n}` }));
  ['p1', 'p2', 'p3'].forEach((id, n) => runner(id, { group_id: `g${n + 1}` }));
  trainees.forEach((id, n) => runner(id, { is_academy: true, academy_track: n % 2 ? 'online' : null }));
  flags('saturday_plan_push', 'send_approval_gate');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });


const on = (day: number, il: string) => { vi.setSystemTime(new Date(`2026-12-${day}T${il}:00+02:00`)); A.resetSendApprovalMemo(); };
const minute = async (day: number, ...times: string[]) => { for (const il of times) { on(day, il); await S.runScheduledPlanPublishes(db.client, new Date()); await runPlanTelling(db.client, new Date()); await runSendApprovals(db.client); } };
const waiting = async () => (await items()).filter((i) => i.state === 'waiting');
const marks = () => db.tables.scheduled_notifications.filter((r) => r.kind === 'plan_told').map((r) => r.audience_id).sort();
/** From 17:01, the owner says yes to what is open; who heard by 20:00. */
const saturday = async () => { await minute(26, '17:01'); for (const i of await waiting()) await answer(i); await minute(26, '17:30', '18:00', '18:01', '18:05', '19:55'); return told(); };
const ALL = ['p1', 'p2', 'p3'], NOW = { announce: 'now' };
const now = async (o: object = {}, who: string | null = null) => { on(25, '12:05'); await publish(who, { ...NOW, ...o }); await minute(25, '12:06', '12:07'); };

describe('"publish and tell now", the gate on', () => {
  it('while it waits nobody is recorded; the yes sends it, records them, and Saturday says nothing more', async () => {
    await now();
    expect([marks(), (await waiting()).map((i) => i.audience.total)]).toEqual([[], [3]]);
    await answer((await waiting())[0]); await minute(25, '12:09');
    expect([told(), marks()]).toEqual([ALL, ALL]);
    expect(await saturday()).toEqual(ALL);
  });
  it.each([['no', true], ['no answer', false]])('%s: nobody hears, and Saturday tells each once', async (_n, stop) => {
    await now(); if (stop) await answer((await waiting())[0], 'stop');
    await minute(25, '13:30', '14:00');
    expect([told(), marks()]).toEqual([[], []]);
    expect(await saturday()).toEqual(ALL);
    expect(marks()).toEqual(ALL);
  });
  it.each([['no', true], ['no answer', false]])('a trainee\'s own week, %s: the same', async (_n, stop) => {
    await now({}, 't1'); if (stop) await answer((await waiting())[0], 'stop'); await minute(25, '13:30');
    expect(await saturday()).toEqual(['t1']);
  });
  it('still open on Saturday: Saturday does not tell them beside it; the yes does, once', async () => {
    on(26, '17:20'); await publish(null, { ...NOW, message: 'נפגשים בפארק' }); await minute(26, '17:21', '17:22');
    for (const i of await waiting()) if (!i.text.includes('בפארק')) await answer(i);
    await minute(26, '18:00', '18:05');
    expect(told()).toEqual([]);
    await answer((await waiting()).find((i) => i.text.includes('בפארק'))!); await minute(26, '18:07', '18:10', '19:00');
    expect(told()).toEqual(ALL);
  });
  it('open on Saturday and then a no: Saturday, approved, still tells them before 20:00', async () => {
    on(26, '17:20'); await publish(null, { ...NOW }); await minute(26, '17:21', '17:22');
    const all = await waiting(), sat = all.find((i) => i.countMayGrow)!, own = all.find((i) => !i.countMayGrow)!;
    await answer(sat); await minute(26, '18:00'); expect(told()).toEqual([]);
    await answer(own, 'stop'); await minute(26, '18:05', '18:10');
    expect(told()).toEqual(ALL);
  });
  it.each([['yes', true], ['no', false]])('a trainee\'s own week, also to the watch, with the coach\'s words, %s: the watch says nothing beside it', async (_n, yes) => {
    db.tables.athletes.find((a) => a.id === 't1')!.garmin_auth = { a: 1 };
    await now({ push: true, message: 'שבוע קל לפני המרוץ' }, 't1');
    expect([h.watch, h.said, marks(), told()]).toEqual([['t1'], [], [], []]);
    await answer((await waiting())[0], yes ? 'approve' : 'stop'); await minute(25, '12:09');
    expect([told(), marks()]).toEqual(yes ? [['t1'], ['t1']] : [[], []]);
    if (yes) expect(h.notes[0].copy('he').body).toContain('שבוע קל לפני המרוץ');
    expect([await saturday(), h.said]).toEqual([['t1'], []]);
  });
  it('a send to one watch: the gate on and not told, it speaks and is recorded; what waits is not read, it does not', async () => {
    on(25, '12:05');
    const ask = () => mayTellOf(db.client, W, 'p1', 'watch', { today: '2026-12-25', news: false, plan: 'club' });
    fails = (q) => q.table === 'app_settings'; expect([await ask(), marks()]).toEqual([false, []]);
    fails = () => false; expect([await ask(), marks()]).toEqual([true, ['p1']]);
    expect(await ask()).toBe(false);
  });
  it('the gate off: what waits is not looked for', async () => {
    flags('saturday_plan_push'); on(25, '12:05');
    let reads = 0; fails = (q) => { if (q.table === 'app_settings') reads++; return false; };
    expect(await mayTellOf(db.client, W, 'p1', 'watch', { today: '2026-12-25', news: false, plan: 'club' })).toBe(true);
    expect([reads, marks()]).toEqual([0, ['p1']]);
  });
  it('"tell me when the plan is up", without a message of the coach, and a no: Saturday tells everybody', async () => {
    db.tables.athletes.find((a) => a.id === 'p1')!.notification_prefs = { plan_ready: true };
    await now({ announce: undefined, notify: false });
    expect([marks(), (await waiting()).map((i) => i.audience.total)]).toEqual([[], [1]]);
    await answer((await waiting())[0], 'stop');
    expect(await saturday()).toEqual(ALL);
  });
  it('told meanwhile by another door: the approved message leaves them out', async () => {
    await now(); await answer((await waiting())[0]);
    await claimTold(db.client, W, 'club', ['p2'], 'watch'); await minute(25, '12:09');
    expect(told()).toEqual(['p1', 'p3']);
  });
  it('who was told is not read at the release: nothing goes, and the next run sends to all', async () => {
    await now(); await answer((await waiting())[0]);
    fails = (q) => q.table === 'scheduled_notifications'; await minute(25, '12:09'); expect(told()).toEqual([]);
    fails = () => false; await minute(25, '12:20', '12:25');
    expect(told()).toEqual(ALL);
  });
  it('recorded, and then the read after it failed: the next run still sends to all', async () => {
    await now(); await answer((await waiting())[0]);
    const list = ALL.map((athleteId) => ({ athleteId, kind: 'plan_published', url: '/', copy: () => ({ title: 't', body: 'b' }), tells: { marks: [{ week: W, whose: 'club' as const }], first: true as const } }));
    expect(await claimApproved(db.client, 'one', list)).toHaveLength(3);
    expect(await claimApproved(db.client, 'one', list)).toHaveLength(3);
    expect(await claimApproved(db.client, 'another', list)).toHaveLength(0);
  });
  it('recorded, nothing went, and what it says is no longer so for one of them: the next run still sends to them', async () => {
    await now(); await answer((await waiting())[0]);
    h.down = true; await minute(25, '12:09'); expect([told(), marks()]).toEqual([[], ALL]);
    h.down = false; h.gone = ['p2']; await minute(25, '12:20', '12:25'); expect(told()).toEqual(ALL);
  });
  it('no longer so before anybody was recorded: left out, and not recorded', async () => {
    await now(); await answer((await waiting())[0]);
    h.gone = ['p2']; await minute(25, '12:09', '12:20'); expect([told(), marks()]).toEqual([['p1', 'p3'], ['p1', 'p3']]);
  });
  it('taken down after a no and published again now: a yes tells them, once', async () => {
    await now(); await answer((await waiting())[0], 'stop'); await minute(25, '12:20');
    on(25, '12:30'); await S.unpublish(db.client, W); on(25, '12:35'); await publish(null, NOW); await minute(25, '12:36', '12:37');
    for (const i of await waiting()) await answer(i); await minute(25, '12:40');
    expect(told()).toEqual(ALL); expect(await saturday()).toEqual(ALL);
  });
  it('a change with a message, to people who were not told yet, and a no: Saturday tells them', async () => {
    on(25, '12:05'); await publish(null, { announce: undefined, notify: false });
    on(25, '12:30'); const d = await S.saveDraft(db.client, W, plan('אחר'), 'coach', null); await S.publishVersion(db.client, d, S.defaultOpts({ push: false, announce: 'now', scope: 'everyone' }), 'coach'); await minute(25, '12:31', '12:32');
    expect((await waiting()).length).toBeGreaterThan(0);
    expect(marks()).toEqual([]);
    for (const i of await waiting()) await answer(i, 'stop');
    expect(await saturday()).toEqual(ALL);
  });
});
describe('a week published at an hour somebody chose, the gate on', () => {
  it.each([['no', true], ['no answer', false]])('%s: the week goes up without its message, nobody is recorded, and Saturday tells them', async (_n, stop) => {
    on(25, '12:05'); const d = await S.saveDraft(db.client, W, plan(), 'coach', null);
    Object.assign(db.tables.weekly_plan_versions.find((v) => v.id === d.id)!, { state: 'scheduled', publish_at: new Date('2026-12-25T15:00:00+02:00').toISOString(), publish_opts: S.defaultOpts({ push: false }) });
    await minute(25, '14:01'); if (stop) await answer((await waiting())[0], 'stop');
    await minute(25, '15:00', '15:01');
    expect([told(), marks()]).toEqual([[], []]);
    expect(await saturday()).toEqual(ALL);
  });
});
/** The same on the commit before this one. */
it('the gate off: told at once, recorded, and not again on Saturday', async () => {
  flags('saturday_plan_push'); on(25, '12:05'); await publish(null, NOW);
  expect([told(), marks()]).toEqual([ALL, ALL]);
  await minute(26, '17:01', '18:00', '18:05'); expect(told()).toEqual(ALL);
});
