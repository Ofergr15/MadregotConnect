// "There is a plan for the week", once per runner and week (item 153, switch saturday_plan_push).
// The real publish and the real clock over the memory database; only the phone and the watch are fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

type Note = { athleteId: string; kind: string; category: string; url: string; copy: (l: string) => { title: string; body: string } };
let db: ReturnType<typeof createMemoryDb>;
let broken: (q: { table: string; op: string; filters: string[] }) => boolean = () => false;
const h = vi.hoisted(() => ({ notes: [] as unknown[], watch: [] as Array<{ id: string; notify?: boolean }>, cutAt: Infinity, youth: { ids: new Set<string>(), failed: false } }));
const notes = () => h.notes as Note[];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { athlete: { id: string }; notify?: boolean }) => { h.watch.push({ id: o.athlete.id, notify: o.notify }); return { status: 'success' }; } }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (n: unknown) => { h.notes.push(n); return {}; }, notifyAthletes: async (l: unknown[]) => { if (h.notes.length >= h.cutAt) throw new Error('cut'); h.notes.push(...l); return []; } }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => undefined }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => undefined }));
vi.mock('@/lib/youth/world', async (real) => ({ ...(await real<object>()), youthAthleteIds: async () => h.youth }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'coach', isStaff: true } }) }));

const S = await import('@/lib/plan-builder/server');
const T = await import('@/lib/plan-builder/week-told');
const { runPlanTelling, waitingAt } = await import('@/lib/plan-builder/week-told-clock');
const route = await import('@/app/api/plan-builder/weeks/[week]/publish/route');
const weekRoute = await import('@/app/api/plan-builder/weeks/[week]/route');

const W = '2026-12-27'; // the coming week; its Saturday is 26.12, Israel = UTC+2
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const tick = (iso?: string) => { if (iso) at(iso); return runPlanTelling(db.client, new Date()); };
const plan = (name = 'טמפו', extra: number[] = []) => ({ workouts: [2, ...extra].map((d) => ({ dayOfWeek: d, name, distanceMinKm: 10, distanceMaxKm: 10, steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'no_target' }] })) }) as never;
const publish = async (o: object = {}, who: string | null = null, body = plan(), week = W) =>
  S.publishVersion(db.client, await S.saveDraft(db.client, week, body, 'coach', who), S.defaultOpts({ push: false, ...o }), 'coach');
const told = (kind?: string) => notes().filter((n) => !kind || n.kind === kind).map((n) => n.athleteId).sort();
const PACKS = ['p1', 'p2', 'p3'];
const SAT18 = '2026-12-26T16:01:00Z';
const flag = (on: boolean) => { db.tables.feature_enablements = [{ feature: 'saturday_plan_push', scope_type: 'club', scope_id: '*', enabled: on }]; };
const runner = (id: string, o: object = {}) => db.tables.athletes.push({ id, name: `name-${id}`, status: 'active', approved: true, role: 'runner', garmin_auth: null, is_academy: false, group_id: null, notification_prefs: {}, availability: 'active', ...o });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T14:20:00Z') });
  h.notes.length = 0; h.watch.length = 0; h.cutAt = Infinity; h.youth = { ids: new Set(), failed: false }; broken = () => false;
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
      workout_deliveries: ['id', 'plan_id'], activity_plan_matches: ['weekly_plan_id', 'workout_key'], app_settings: ['key', 'value'],
    },
    unique: { scheduled_notifications: [['id']] },
    fail: (q) => (broken(q) ? { code: '57014', message: 'timeout' } : null),
  });
  db.client.rpc = async () => ({ data: true, error: null });
  db.client.storage = { from: () => ({ list: async () => ({ data: [], error: null }) }) };
  [[1, 'SUB 2:30'], [2, 'SUB 2:35'], [3, 'SUB 2:45']].forEach(([n, goal]) => db.tables.groups.push({ id: `g${n}`, coach_id: COACH_ID, name: `קבוצה ${n}`, pace_profile: { marathonGoal: goal }, created_at: `2026-01-0${n}` }));
  PACKS.forEach((id, i) => runner(id, { group_id: `g${i + 1}` }));
  runner('front', { is_academy: true }); runner('online', { is_academy: true, academy_track: 'online' }); runner('nobody');
  flag(true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the round hour', () => {
  const il = (iso: string) => T.nextRoundHour(new Date(iso)).toISOString();
  it.each([
    ['16:20 → 17:00', '2026-12-24T14:20:00Z', '2026-12-24T15:00:00.000Z'],
    ['17:00 sharp → 18:00', '2026-12-24T15:00:00Z', '2026-12-24T16:00:00.000Z'],
    ['20:59 → 21:00', '2026-12-24T18:59:00Z', '2026-12-24T19:00:00.000Z'],
    ['21:10 → 07:00 tomorrow', '2026-12-24T19:10:00Z', '2026-12-25T05:00:00.000Z'],
    ['00:30 → 07:00', '2026-12-24T22:30:00Z', '2026-12-25T05:00:00.000Z'],
    ['06:15 → 07:00', '2026-12-25T04:15:00Z', '2026-12-25T05:00:00.000Z'],
    ['Saturday 17:40 → 18:00', '2026-12-26T15:40:00Z', '2026-12-26T16:00:00.000Z'],
    ['Friday 23:00 → Saturday 07:00', '2026-12-25T21:00:00Z', '2026-12-26T05:00:00.000Z'],
    // The clock goes forward on Friday 26.3.2027 at 02:00 and back on Sunday 31.10.2027 at 02:00.
    ['the night of the spring change', '2027-03-25T20:30:00Z', '2027-03-26T04:00:00.000Z'],
    ['the night of the autumn change', '2027-10-30T19:30:00Z', '2027-10-31T05:00:00.000Z'],
  ])('%s', (_n, from, to) => expect(il(from)).toBe(to));
});

describe('a run that is cut in the middle of a group', () => {
  it('a send that ended leaves nobody "not known", also when that could not be asked', async () => {
    runner('m1');
    await T.tellWeek(db.client, { week: W, who: null, door: 'saturday' }, ['m1']);
    expect([told(), await T.notKnownOfWeek(db.client, W, null, Date.now() + 3_600_000)]).toEqual([['m1'], 0]);
    broken = () => true;
    expect(await T.notKnownOfWeek(db.client, W, null)).toBe(0);
  });
  it('ten at most are recorded and were not told; the next run tells everybody after them, and nobody twice', async () => {
    const ids = Array.from({ length: 34 }, (_, i) => `m${i}`);
    ids.forEach((id) => runner(id));
    const tell = () => T.tellWeek(db.client, { week: W, who: null, door: 'saturday' }, ids);
    const recorded = () => db.tables.scheduled_notifications.filter((r) => r.kind === T.TOLD_KIND).length;
    h.cutAt = 20;
    await expect(tell()).rejects.toThrow('cut');
    expect([told().length, recorded()]).toEqual([20, 30]);
    // The ten can be told apart: said, once the send can no longer be running, and never sent again by itself.
    const now = Date.now();
    expect(await T.notKnownOfWeek(db.client, W, null, now + 60_000)).toBe(0);
    expect(await T.notKnownOfWeek(db.client, W, null, now + 4 * 60_000)).toBe(10);
    expect(await T.notKnownOfWeek(db.client, '2027-01-03', null, now + 4 * 60_000)).toBe(0);
    h.cutAt = Infinity;
    await tell();
    expect([told().length, new Set(told()).size, recorded()]).toEqual([24, 24, 34]);
    expect(await T.notKnownOfWeek(db.client, W, null, now + 4 * 60_000)).toBe(10);
    // The page of the week has it.
    vi.setSystemTime(now + 4 * 60_000);
    const page = async () => (await weekRoute.GET(new Request('http://x.test') as never, { params: Promise.resolve({ week: W }) })).json();
    expect((await page()).messageNotKnown).toBe(10);
    flag(false);
    expect(await page()).not.toHaveProperty('messageNotKnown');
  });
});

describe('published with no choice', () => {
  it('waits for the round hour, tells each pack runner once, and two runs do not double', async () => {
    const r = await publish({ announce: 'hour', push: true });
    expect(r).toMatchObject({ announceAt: '2026-12-24T15:00:00.000Z', notified: 0 });
    await tick('2026-12-24T14:55:00Z');
    expect(told()).toEqual([]);
    at('2026-12-24T15:00:10Z');
    await Promise.all([tick(), tick()]);
    await tick('2026-12-24T15:05:00Z');
    await tick(SAT18);
    expect(told()).toEqual(PACKS);
    expect(notes()[0]).toMatchObject({ kind: 'plan_published', category: 'program', url: '/dashboard/program?week=2026-12-27' });
    expect(notes()[0].copy('he')).toEqual({ title: 'יש תוכנית חדשה לשבוע', body: 'השבוע שמתחיל ב-27.12' });
  });
  it('the watch gets the week at once, without a message of its own', async () => {
    db.tables.athletes[0].garmin_auth = {};
    await publish({ announce: 'hour', push: true });
    expect(h.watch).toContainEqual({ id: 'p1', notify: false });
  });
  it('taken back before the hour: nothing goes, then or on Saturday', async () => {
    await publish({ announce: 'hour' });
    await S.unpublish(db.client, W);
    await tick('2026-12-24T15:01:00Z');
    await tick(SAT18);
    expect(told()).toEqual([]);
  });
  it('replaced before the hour: one message, at the first hour, with the new week’s words', async () => {
    await publish({ announce: 'hour', message: 'ישן' });
    at('2026-12-24T14:58:00Z');
    expect(await publish({ announce: 'hour', message: 'חדש' }, null, plan('חזרות'))).toMatchObject({ announceAt: '2026-12-24T15:00:00.000Z' });
    await tick('2026-12-24T15:01:00Z');
    expect(told()).toEqual(PACKS);
    expect(notes()[0].copy('he').body).toBe('חדש');
  });
  it('replaced before the hour with "send now": told now as a new week, and the hour is silent', async () => {
    await publish({ announce: 'hour' });
    at('2026-12-24T14:40:00Z');
    expect(await publish({}, null, plan('חזרות'))).toMatchObject({ announceAt: null, notified: 3 });
    await tick('2026-12-24T15:01:00Z');
    expect(told('plan_published')).toEqual(PACKS);
    expect(notes()).toHaveLength(3);
  });
  it('published at night: 07:00, not before', async () => {
    at('2026-12-24T21:30:00Z');
    expect(await publish({ announce: 'hour' })).toMatchObject({ announceAt: '2026-12-25T05:00:00.000Z' });
    for (const t of ['2026-12-24T22:00:00Z', '2026-12-25T04:59:00Z']) await tick(t);
    expect(told()).toEqual([]);
    await tick('2026-12-25T05:00:30Z');
    expect(told()).toEqual(PACKS);
  });
  it('a week another door put up (the web planner) waits for its round hour too; one far ahead waits for its Saturday', async () => {
    const put = async (week: string, id: string) => {
      db.tables.weekly_plans.push({ id, coach_id: COACH_ID, athlete_id: null, week_start_date: week, parsed_workouts: plan(), status: 'pushed', created_at: '2026-12-24' });
      await S.recordLegacyPlanWrite(db.client, { weekStart: week, parsed: plan(), status: 'pushed', planId: id, kind: 'pwa' });
    };
    await put(W, 'a'); await put('2027-01-10', 'b');
    await tick('2026-12-24T15:01:00Z');
    expect(told()).toEqual(PACKS);
    expect(new Set(notes().map((n) => n.url))).toEqual(new Set(['/dashboard/program?week=2026-12-27']));
  });
  it('a week out without the watches (question 67): whoever got no watch message hears of it once, with or without a watch', async () => {
    db.tables.weekly_plans.push({ id: 'a', coach_id: COACH_ID, athlete_id: null, week_start_date: W, parsed_workouts: plan(), status: 'pushed', created_at: '2026-12-24' });
    await S.recordLegacyPlanWrite(db.client, { weekStart: W, parsed: plan(), status: 'pushed', planId: 'a', kind: 'pwa' });
    // The watch of one of them got it, and said so.
    expect(await T.mayTellOf(db.client, W, PACKS[0], 'watch', { today: '2026-12-24', news: false, plan: 'club' })).toBe(true);
    for (const t of ['2026-12-24T15:01:00Z', '2026-12-24T15:06:00Z', SAT18]) await tick(t);
    expect(told()).toEqual(PACKS.slice(1));
  });
  it('a watch send with "tell the runners" off says nothing at the hour, also for the week it only confirmed; Saturday does', async () => {
    db.tables.weekly_plans.push({ id: 'a', coach_id: COACH_ID, athlete_id: null, week_start_date: W, parsed_workouts: plan(), status: 'pushed', created_at: '2026-12-24' });
    const w = { weekStart: W, parsed: plan(), status: 'pushed', planId: 'a' };
    await S.recordLegacyPlanWrite(db.client, { ...w, kind: 'pwa' });
    await S.recordLegacyPlanWrite(db.client, { ...w, kind: 'watch-send', keepSchedule: true, startedAt: '2026-12-24T14:21:00Z', quiet: true });
    expect(db.tables.weekly_plan_versions).toHaveLength(1);
    await tick('2026-12-24T15:01:00Z');
    expect(notes()).toEqual([]);
    await tick(SAT18);
    expect(told()).toEqual(PACKS);
  });
});

describe('Saturday 18:00', () => {
  const quietly = (who: string | null = null, o: object = {}) => publish({ notify: false, ...o }, who);
  it('whoever has a published plan and was not told, with or without a watch, once', async () => {
    await quietly(); await quietly('front'); await quietly('online');
    await tick('2026-12-26T15:59:00Z');
    expect(told()).toEqual([]);
    await Promise.all([tick(SAT18), tick(SAT18)]);
    await tick('2026-12-26T17:30:00Z');
    expect(told()).toEqual(['front', 'online', ...PACKS].sort());
  });
  it('no plan, a draft or a week timed for later: nothing', async () => {
    await S.saveDraft(db.client, W, plan(), 'coach');
    const d = await S.saveDraft(db.client, W, plan(), 'coach', 'front');
    Object.assign(db.tables.weekly_plan_versions.find((v) => v.id === d.id)!, { state: 'scheduled', publish_at: '2026-12-26T19:00:00Z', publish_opts: S.defaultOpts() });
    await tick(SAT18);
    expect(notes()).toEqual([]);
  });
  it('told by "send now", by a timed publish or by the watch: silent', async () => {
    await publish();
    await quietly('front');
    expect(await T.mayTellOf(db.client, W, 'front', 'watch', { today: '2026-12-24', news: false, plan: 'own' })).toBe(true);
    const d = await S.saveDraft(db.client, W, plan(), 'coach', 'online');
    Object.assign(db.tables.weekly_plan_versions.find((v) => v.id === d.id)!, { state: 'scheduled', publish_at: '2026-12-25T10:00:00Z', publish_opts: S.defaultOpts({ push: false }) });
    at('2026-12-25T10:01:00Z');
    await S.runScheduledPlanPublishes(db.client, new Date());
    expect(told()).toEqual(['online', ...PACKS].sort());
    await tick(SAT18);
    expect(notes()).toHaveLength(4);
  });
  it('injured, on a break, not approved, removed, under 21, and in no pack: nothing', async () => {
    const no = { group_id: 'g1' };
    runner('hurt', { ...no, availability: 'injured' }); runner('break', { ...no, availability: 'paused' }); runner('new', { ...no, approved: false });
    runner('gone', { ...no, status: 'removed' }); runner('young', no); h.youth.ids.add('young');
    await quietly();
    await tick(SAT18);
    expect(told()).toEqual(PACKS);
  });
  it('on a break with days: nothing while it lasts, and told once it is over', async () => {
    const off = (until: string) => ({ group_id: 'g1', availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'trip', from: '2026-12-20', until }) });
    runner('away', off('2026-12-28')); runner('back', off('2026-12-25'));
    await quietly();
    await tick(SAT18);
    expect(told()).toEqual(['back', ...PACKS].sort());
  });
  it('a trainee who is in a pack too hears of their own week, not the club’s', async () => {
    Object.assign(db.tables.athletes.find((a) => a.id === 'p2')!, { is_academy: true });
    await quietly(); await quietly('p2');
    await tick(SAT18);
    expect(told()).toEqual(PACKS);
    expect(notes().find((n) => n.athleteId === 'p2')!.url).toBe('/dashboard/academy?open=2026-12-29');
  });
  it('a trainee who left the academy: nothing for the old week', async () => {
    await quietly('front');
    db.tables.athletes.find((a) => a.id === 'front')!.is_academy = false;
    await tick(SAT18);
    expect(notes()).toEqual([]);
  });
  it('a week that went up before the switch was turned on: silent, its runners were told then', async () => {
    flag(false);
    await publish(); await quietly('front');
    flag(true);
    db.tables.feature_enablements[0].set_at = '2026-12-25T08:00:00Z';
    h.notes.length = 0;
    await tick(SAT18);
    expect(notes()).toEqual([]);
  });
  it('published at 18:20 with no choice: 19:00, not at once; asked to say nothing: silent', async () => {
    at('2026-12-26T16:20:00Z');
    await publish({ announce: 'hour' });
    await quietly('front');
    await tick('2026-12-26T16:25:00Z');
    expect(notes()).toEqual([]);
    await tick('2026-12-26T17:00:20Z');
    expect(told()).toEqual(PACKS);
  });
});

describe('what could not be read or written', () => {
  it.each([
    ['the record', (q: { table: string; op: string }) => q.table === 'scheduled_notifications' && q.op === 'upsert'],
    ['who was told', (q: { table: string; op: string }) => q.table === 'scheduled_notifications' && q.op === 'select'],
    ['the runners', (q: { table: string; op: string }) => q.table === 'athletes'],
    ['the versions', (q: { table: string; op: string }) => q.table === 'weekly_plan_versions'],
    ['the plans', (q: { table: string; op: string }) => q.table === 'weekly_plans'],
  ])('%s: nobody is told, no name is logged, and the next run does it', async (_n, fails) => {
    await publish({ notify: false });
    broken = fails;
    const failed: string[] = [];
    at(SAT18);
    await runPlanTelling(db.client, new Date(), { onFail: (what) => failed.push(what) });
    expect(notes()).toEqual([]);
    expect(failed.length).toBeGreaterThan(0);
    expect(JSON.stringify([failed, vi.mocked(console.error).mock.calls])).not.toMatch(/name-|"p1"/);
    broken = () => false;
    await tick('2026-12-26T16:06:00Z');
    expect(told()).toEqual(PACKS);
  });
  it('who is under 21 was not read: nobody', async () => {
    await publish({ notify: false });
    h.youth.failed = true;
    await tick(SAT18);
    expect(notes()).toEqual([]);
  });
  it('"send now" that could not be recorded says so, and Saturday tells them', async () => {
    broken = (q) => q.table === 'scheduled_notifications';
    expect(await publish()).toMatchObject({ notified: 0, notTold: true });
    expect(notes()).toEqual([]);
    broken = () => false;
    await tick(SAT18);
    expect(told()).toEqual(PACKS);
  });
});

describe('a person’s "send now"', () => {
  it('a change of a week they know is an update, and Saturday is silent', async () => {
    await publish();
    h.notes.length = 0;
    await publish({ scope: 'everyone' }, null, plan('חזרות'));
    expect(told('plan_changed')).toEqual(PACKS);
    await tick(SAT18);
    expect(notes()).toHaveLength(3);
  });
  it('taken back and published again: those who were told get an update, not "a new plan" twice', async () => {
    await publish();
    await S.unpublish(db.client, W);
    h.notes.length = 0;
    at('2026-12-24T14:30:00Z');
    await publish({}, null, plan('חזרות'));
    expect(told('plan_changed')).toEqual(PACKS);
    expect(told('plan_published')).toEqual([]);
  });
  it('whoever asked for "the plan is up" gets one message, also with the plan messages closed', async () => {
    db.tables.athletes[0].notification_prefs = { plan_ready: true, program: false };
    db.tables.athletes[1].notification_prefs = { plan_ready: true };
    await publish();
    expect(told()).toEqual(PACKS);
    expect(told('plan_ready')).toEqual(['p1']);
  });
});

describe('a trainee who is in a pack too: the club’s week and their own are two plans', () => {
  const both = () => { db.tables.athletes.find((a) => a.id === 'p2')!.is_academy = true; };
  const toP2 = () => notes().filter((n) => n.athleteId === 'p2').map((n) => [n.kind, n.url]);
  const CLUB = ['plan_published', '/dashboard/program?week=2026-12-27'], OWN = ['plan_published', '/dashboard/academy?open=2026-12-29'];
  it('the club’s first, then their own at its hour: they hear of both, once', async () => {
    both(); await publish();
    const d = await S.saveDraft(db.client, W, plan(), 'coach', 'p2');
    Object.assign(db.tables.weekly_plan_versions.find((v) => v.id === d.id)!, { state: 'scheduled', publish_at: '2026-12-25T10:00:00Z', publish_opts: S.defaultOpts({ push: false }) });
    at('2026-12-25T10:01:00Z');
    await S.runScheduledPlanPublishes(db.client, new Date());
    await tick(SAT18);
    expect(toP2()).toEqual([CLUB, OWN]);
  });
  it('the same with their own at the round hour, or left for Saturday', async () => {
    both(); await publish(); await publish({ announce: 'hour' }, 'p2');
    await tick('2026-12-24T15:01:00Z'); await tick(SAT18);
    expect(toP2()).toEqual([CLUB, OWN]);
  });
  it('their own first, then the club’s "send now": nothing of the club’s', async () => {
    both(); await publish({}, 'p2'); await publish(); await tick(SAT18);
    expect(toP2()).toEqual([OWN]);
    expect(told()).toEqual(PACKS);
  });
  it('"updated" is said of the week that is theirs: not of the club’s once they have their own', async () => {
    both(); await publish(); await publish({}, 'p2');
    h.notes.length = 0;
    await publish({ scope: 'everyone' }, null, plan('חזרות'));
    expect(told('plan_changed')).toEqual(['p1', 'p3']);
    await publish({}, 'p2', plan('חזרות'));
    expect(toP2().map(([kind]) => kind)).toEqual(['plan_changed']);
  });
  it('neither was told before Saturday 18:00: one message, about their own week', async () => {
    both(); await publish({ notify: false }); await publish({ notify: false }, 'p2');
    await tick(SAT18); await tick('2026-12-26T16:06:00Z');
    expect(toP2()).toEqual([OWN]);
  });
  it('whose week is whose was not read at the publish: nobody then, everybody on Saturday', async () => {
    broken = (q) => q.table === 'weekly_plans' && q.op === 'select' && q.filters.some((f) => f.includes('athlete_id=not.is'));
    expect(await publish()).toMatchObject({ notified: 0, notTold: true });
    expect(notes()).toEqual([]);
    broken = () => false;
    await tick(SAT18);
    expect(told()).toEqual(PACKS);
  });
});

describe('the watch', () => {
  const may = (o: { today?: string; news?: boolean } = {}) => T.mayTellOf(db.client, W, 'p1', 'watch', { today: '2026-12-24', news: false, plan: 'club', ...o });
  it('first to tell = goes; told before = silent; a correction, or in the middle of the week = goes', async () => {
    expect(await may()).toBe(true);
    expect(await may()).toBe(false);
    expect(await may({ news: true })).toBe(true);
    expect(await may({ today: '2026-12-28' })).toBe(true);
  });
});

describe('the texts', () => {
  const copyOf = (id: string, l = 'he') => notes().find((n) => n.athleteId === id)!.copy(l);
  it('frontal and online; "week X of the preparation" only as the coach typed it', async () => {
    await publish({ prepWeek: 7 }, 'front', plan('טמפו', [4]));
    await publish({}, 'online', plan('טמפו', [4]));
    expect(copyOf('front')).toEqual({ title: 'התוכנית לשבוע מוכנה', body: 'שבוע 7 של ההכנה · השבוע שמתחיל ב-27.12' });
    expect(copyOf('online').title).toBe('התוכנית האישית לשבוע מוכנה');
    expect(copyOf('online').body).toMatch(/^שלישי: טמפו.* · חמישי: טמפו/);
    expect(copyOf('front', 'en')).toEqual({ title: 'The plan for the week is ready', body: 'Week 7 of the preparation · The week that starts on 27.12' });
  });
  it('academy_track_from_form: the words go by the form where nobody chose, and the same people are told', async () => {
    const [online, packs] = [{ focus: 'רק תכנית אימון און ליין ומעקב' }, { focus: 'שילוב עם מפגשים פיזיים' }];
    db.tables.feature_enablements.push({ feature: 'academy_track_from_form', scope_type: 'club', scope_id: '*', enabled: true });
    const own = 'התוכנית האישית לשבוע מוכנה', week = 'התוכנית לשבוע מוכנה';
    runner('f1', { is_academy: true, academy_intake: online }); runner('f2', { is_academy: true, academy_intake: packs });
    runner('f3', { is_academy: true, academy_track: 'frontal', academy_intake: online }); runner('f4', { is_academy: true, academy_intake: online, is_youth: true });
    for (const id of ['front', 'online', 'f1', 'f2', 'f3', 'f4']) await publish({}, id);
    expect(told()).toEqual(['f1', 'f2', 'f3', 'f4', 'front', 'online']);
    expect(['front', 'online', 'f1', 'f2', 'f3', 'f4'].map((id) => copyOf(id).title)).toEqual([week, own, own, week, week, week]);
  });
  it.each([0, 61, 2.5, '7', null])('a typed week that is no week number (%s) is dropped', (prepWeek) => {
    expect(S.defaultOpts({ prepWeek } as never)).not.toHaveProperty('prepWeek');
  });
});

describe('the publish route', () => {
  const call = async (body: object) => {
    await S.saveDraft(db.client, W, plan(), 'coach');
    const r = await route.POST(new Request('http://x/publish', { method: 'POST', body: JSON.stringify(body) }) as never, { params: Promise.resolve({ week: W }) });
    return r.json();
  };
  it('neither "now" nor a time = up now, told at the round hour, and the answer says when', async () => {
    expect(await call({ push: false })).toMatchObject({ published: true, announceAt: '2026-12-24T15:00:00.000Z' });
  });
  it('"now", as today’s screens send it, tells at once', async () => {
    expect(await call({ mode: 'now', push: false })).toMatchObject({ published: true, announceAt: null, notified: 3 });
  });
  it('switch off: the default is a timed publish, as before', async () => {
    flag(false);
    expect(await call({ push: false })).toEqual({ scheduled: true, publishAt: '2026-12-25T18:00:00.000Z' });
  });
});

const page = async () => (await weekRoute.GET(new NextRequest('http://x/week'), { params: Promise.resolve({ week: W }) })).json();
/** What the page of a trainee's week gets for `announceAt`. */
const waitsFor = (who: string) => waitingAt(db.client, W, who);
const HOUR = '2026-12-24T15:00:00.000Z', AFTER = '2026-12-24T15:01:00Z';

describe('told, taken back and published again', () => {
  const again = async (who: string | null = null) => {
    await publish({}, who);
    at('2026-12-24T14:30:00Z');
    await S.unpublish(db.client, W, who);
    at('2026-12-24T14:31:00Z');
    h.notes.length = 0;
  };
  it('with no choice: "updated" at the hour the answer promised, once, and "a new plan" to whoever joined since', async () => {
    await again();
    runner('late', { group_id: 'g1' });
    expect(await publish({ announce: 'hour' }, null, plan('חזרות'))).toMatchObject({ announceAt: HOUR });
    expect((await page()).announceAt).toBe(HOUR);
    at(AFTER);
    await Promise.all([tick(), tick()]);
    await tick('2026-12-24T15:06:00Z'); await tick(SAT18);
    expect(told('plan_changed')).toEqual(PACKS);
    expect(told('plan_published')).toEqual(['late']);
    expect(notes()).toHaveLength(4);
  });
  // The apps in people's hands read the week of the link for "a new plan" only; with "updated" they open the list of weeks.
  it.each([
    ['Thursday, of the week to come: its own link, as it was', '2026-12-24T14:31:00Z', null, '/dashboard/program?week=2026-12-27'],
    ['Monday, of the week that the home screen shows: that screen', '2026-12-28T08:00:00Z', null, '/dashboard'],
    ['Saturday 19:59, of the week to come', '2026-12-26T17:59:00Z', null, '/dashboard/program?week=2026-12-27'],
    ['Saturday 20:01, the home screen has turned to it', '2026-12-26T18:01:00Z', null, '/dashboard'],
    ['a trainee’s own week: their day in the academy, as it was', '2026-12-28T08:00:00Z', 'front', '/dashboard/academy?open='],
  ] as const)('where "updated" opens. %s', async (_n, iso, who, url) => {
    await again(who);
    at(iso);
    await publish({}, who, plan('חזרות'));
    const updated = notes().filter((n) => n.kind === 'plan_changed');
    expect(updated.map((n) => n.athleteId)).toEqual(who ? [who] : PACKS);
    for (const n of updated) expect(n.url!.startsWith(url)).toBe(true);
    if (!who) expect(new Set(updated.map((n) => n.url))).toEqual(new Set([url]));
  });
  it('a trainee’s own week, and a second time taken back: one "updated" for each', async () => {
    await again('front');
    await publish({ announce: 'hour' }, 'front');
    await tick(AFTER);
    at('2026-12-24T15:10:00Z');
    await S.unpublish(db.client, W, 'front');
    at('2026-12-24T15:11:00Z');
    expect(await publish({ announce: 'hour' }, 'front')).toMatchObject({ announceAt: '2026-12-24T16:00:00.000Z' });
    await tick('2026-12-24T16:01:00Z');
    expect(notes().map((n) => [n.athleteId, n.kind])).toEqual([['front', 'plan_changed'], ['front', 'plan_changed']]);
  });
  /** Published by the clock, as the tick does it. */
  const byTheClock = async (body: never, iso: string) => {
    const d = await S.saveDraft(db.client, W, body, 'coach', null);
    const row = db.tables.weekly_plan_versions.find((v) => v.id === d.id)!, opts = S.defaultOpts({ push: false });
    Object.assign(row, { state: 'scheduled', publish_at: iso, publish_opts: opts });
    at(iso);
    return S.publishVersion(db.client, { ...row } as never, opts, null);
  };
  it('by a timed publish: "updated" once to those who were told, "a new plan" to whoever was not, and all are counted', async () => {
    await again();
    runner('late', { group_id: 'g1' });
    expect(await byTheClock(plan('חזרות'), '2026-12-24T14:35:30Z')).toMatchObject({ notified: 4 });
    expect(told('plan_changed')).toEqual(PACKS);
    expect(told('plan_published')).toEqual(['late']);
    await tick(AFTER); await tick(SAT18);
    expect(notes()).toHaveLength(4);
  });
  it('a timed week the watch told of first: silent for them, and they are not counted', async () => {
    await T.claimTold(db.client, W, 'club', ['p1'], 'watch');
    expect(await byTheClock(plan(), '2026-12-24T14:35:30Z')).toMatchObject({ notified: 2 });
    expect(told()).toEqual(['p2', 'p3']);
  });
  it('"send now" before that hour says it then, and the hour is silent', async () => {
    await again();
    await publish({ announce: 'hour' });
    at('2026-12-24T14:40:00Z');
    await publish({}, null, plan('חזרות'));
    expect(told('plan_changed')).toEqual(PACKS);
    expect((await page()).announceAt).toBeNull();
    await tick(AFTER);
    expect(notes()).toHaveLength(3);
  });
});

describe('no hour is promised that nobody hears at', () => {
  it('all were told since by "send now": the change is told at once', async () => {
    await publish({ announce: 'hour' });
    await publish({}, null, plan('חזרות'));
    h.notes.length = 0;
    expect(await publish({ announce: 'hour', scope: 'everyone' }, null, plan('פארטלק'))).toMatchObject({ announceAt: null, notified: 3 });
    expect(told('plan_changed')).toEqual(PACKS);
    await tick(AFTER);
    expect(notes()).toHaveLength(3);
  });
  it('one was told and two were not: a change before the hour is "updated" now for the one, and the hour tells the others', async () => {
    await publish({ announce: 'hour' });
    at('2026-12-24T14:30:00Z');
    await T.claimTold(db.client, W, 'club', ['p1'], 'watch');
    at('2026-12-24T14:40:00Z');
    expect(await publish({ announce: 'hour', scope: 'everyone' }, null, plan('חזרות'))).toMatchObject({ announceAt: HOUR, notified: 1 });
    expect(notes().map((n) => [n.athleteId, n.kind])).toEqual([['p1', 'plan_changed']]);
    await tick(AFTER); await tick(SAT18);
    expect(told('plan_published')).toEqual(['p2', 'p3']);
    expect(notes()).toHaveLength(3);
  });
  it('an injured trainee: no hour, and the answer says they were not told', async () => {
    db.tables.athletes.find((a) => a.id === 'front')!.availability = 'injured';
    expect(await publish({ announce: 'hour' }, 'front')).toMatchObject({ announceAt: null, notTold: true });
    expect(await waitsFor('front')).toBeNull();
  });
});

describe('the page of the week says whether its message waits', () => {
  it('waits = the hour, for the club and for a trainee; told, asked to say nothing or not published = null', async () => {
    expect((await page()).announceAt).toBeNull();
    await publish({ announce: 'hour' }); await publish({ announce: 'hour' }, 'front'); await publish({ notify: false }, 'online');
    expect((await page()).announceAt).toBe(HOUR);
    expect(await waitsFor('front')).toBe(HOUR);
    expect(await waitsFor('online')).toBeNull();
    await tick(AFTER);
    expect((await page()).announceAt).toBeNull();
  });
  it('not read, or the switch is off: not there, and the page opens', async () => {
    await publish({ announce: 'hour' });
    broken = (q) => q.table === 'scheduled_notifications';
    const r = await page();
    expect(r.published).toBeTruthy();
    expect(r).not.toHaveProperty('announceAt');
    broken = (q) => q.table === 'feature_enablements';
    expect(await page()).not.toHaveProperty('announceAt');
    broken = () => false;
    flag(false);
    expect(await page()).not.toHaveProperty('announceAt');
  });
});

describe('a publish that only marks a workout as important', () => {
  const marked = (name = 'טמפו') => { const p = plan(name) as { workouts: object[] }; return { workouts: p.workouts.map((w) => ({ ...w, important: true })) } as never; };
  it('and says nothing: the first message still goes at its hour, with its own words', async () => {
    await publish({ announce: 'hour', message: 'שבוע טוב' });
    at('2026-12-24T14:40:00Z');
    expect(await publish({ notify: false }, null, marked())).toMatchObject({ announceAt: HOUR });
    expect((await page()).announceAt).toBe(HOUR);
    expect(notes()).toEqual([]);
    await tick(AFTER);
    expect(told('plan_published')).toEqual(PACKS);
    expect(notes()[0].copy('he').body).toBe('שבוע טוב');
  });
  it.each([['the club', null, 'p1'], ['a trainee', 'front', 'front']])('%s: the watch says nothing either while the first message waits; after it, as before', async (_who, who, id) => {
    db.tables.athletes.find((a) => a.id === id)!.garmin_auth = {};
    await publish({ announce: 'hour' }, who);
    at('2026-12-24T14:40:00Z');
    await publish({ notify: false, push: true, overwriteWatch: true }, who, marked());
    expect(h.watch).toEqual(who ? [{ id, notify: false }] : []); // the club's watches: whoever is sent to by hand
    const live = db.tables.weekly_plan_versions.find((v) => v.state === 'published')!.id as string;
    await S.retryPush(db.client, live, [id]);
    expect(h.watch.at(-1)).toEqual({ id, notify: false });
    await tick(AFTER);
    expect(told('plan_published')).toEqual(who ? [who] : PACKS);
    await S.retryPush(db.client, live, [id]);
    expect(h.watch.at(-1)).toEqual({ id, notify: undefined });
  });
  it('after it was told, or over a week that was asked to say nothing: silent', async () => {
    await publish({ announce: 'hour' });
    await tick(AFTER);
    h.notes.length = 0;
    expect(await publish({ notify: false }, null, marked())).toMatchObject({ announceAt: null });
    await publish({ announce: 'hour' }, 'front'); await publish({ notify: false }, 'front', plan('חזרות'));
    expect(await publish({ notify: false }, 'front', marked('חזרות'))).toMatchObject({ announceAt: null });
    await tick('2026-12-24T16:01:00Z');
    expect(notes()).toEqual([]);
  });
  it('a workout that changed too, with nothing said: the hour is silent, as before', async () => {
    await publish({ announce: 'hour' });
    expect(await publish({ notify: false }, null, marked('חזרות'))).toMatchObject({ announceAt: null });
    await tick(AFTER);
    expect(notes()).toEqual([]);
  });
});

describe('whose week it is: one rule', () => {
  const row = (id: string, athlete_id: string | null, manual = false) => db.tables.weekly_plans.push({ id, coach_id: COACH_ID, athlete_id, week_start_date: W, parsed_workouts: { ...(plan() as object), ...(manual ? { manual } : {}) }, status: 'pushed', created_at: '2026-12-24' });
  const recorded = async (athleteId: string, planId: string) => {
    await T.mayTellOf(db.client, W, athleteId, 'watch', { today: '2026-12-24', news: false, plan: { planId } });
    const has = async (whose: 'own' | 'club') => (await T.toldOfWeek(db.client, W, whose, [athleteId])).has(athleteId);
    return [await has('own') && 'own', await has('club') && 'club'].filter(Boolean);
  };
  it('a week by hand is the club’s, a trainee’s is theirs, and one who left the academy has the club’s', async () => {
    row('hand', 'p1', true); row('mine', 'front'); row('left', 'p3');
    expect(await recorded('p1', 'hand')).toEqual(['club']);
    expect(await recorded('front', 'mine')).toEqual(['own']);
    expect(await recorded('p3', 'left')).toEqual(['club']);
    expect([...(await T.ownWeeks(db.client, W)).given]).toEqual(['front']);
  });
  it('a race by hand beside the coach’s week is of their own week; a youth’s week is theirs', async () => {
    row('mine', 'front'); row('race', 'front', true); row('youth', 'nobody'); h.youth.ids.add('nobody');
    expect(await recorded('front', 'race')).toEqual(['own']);
    expect(await recorded('nobody', 'youth')).toEqual(['own']);
  });
  it('who has their own was not read: "updated" goes to nobody who may have one', async () => {
    db.tables.athletes.find((a) => a.id === 'p2')!.is_academy = true;
    await publish(); await publish({}, 'p2');
    h.notes.length = 0;
    broken = (q) => q.table === 'weekly_plans' && q.op === 'select' && q.filters.some((f) => f.includes('athlete_id=not.is'));
    expect(await publish({ scope: 'everyone' }, null, plan('חזרות'))).toMatchObject({ notified: 2, notTold: true });
    expect(told('plan_changed')).toEqual(['p1', 'p3']);
  });
});

describe('the switch is off', () => {
  it('every message at once, one to each runner, nothing recorded, and the clock does nothing', async () => {
    flag(false);
    db.tables.athletes[0].notification_prefs = { plan_ready: true };
    const r = await publish({ announce: 'hour' });
    expect(r).not.toHaveProperty('announceAt');
    expect(told('plan_published')).toEqual(PACKS);
    expect(told('plan_ready')).toEqual([]); // p1 asked for it too, and has just been told by the message above
    expect(notes()[0]).toMatchObject({ url: '/dashboard/program?week=2026-12-27' }); // Thursday: the week is not on the home screen yet
    expect(await T.mayTellOf(db.client, W, 'p1', 'watch', { today: '2026-12-24', news: false, plan: 'club' })).toBe(true);
    const n = notes().length;
    expect(await tick('2026-12-24T15:01:00Z')).toEqual([]);
    expect(await tick(SAT18)).toEqual([]);
    expect(notes()).toHaveLength(n);
    expect(db.tables.scheduled_notifications).toEqual([]);
    expect(db.tables.weekly_plan_versions[0].publish_opts.announce).toBeUndefined();
  });
});
