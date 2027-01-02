import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { splitIntoGroups } from '@/lib/ai/splitGroups';

/**
 * The plan builder's club week follows the owner's rule (2026-12-01): only runners in pace groups
 * 1–3 get it, on the watch, as a push message, and in the numbers the coach confirms. And a week
 * written in the web planner keeps every pack's paces when the builder edits or unpublishes it.
 */

type Sent = { who: string; paceTarget: boolean; steps: Array<{ targetPaceMinPerKm?: number; notes?: string; groupPaces?: unknown }> };
const sent: Sent[] = [];
const told: string[] = [];
const notes: Array<{ athleteId: string; kind: string; url?: string }> = [];
/** What a message did, by runner. None = it arrived on their phone. */
const did: Record<string, object> = {};
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { athlete: { id: string }; paceTarget: boolean; plannedWorkouts: Array<{ steps: Sent['steps'] }> }) => { sent.push({ who: o.athlete.id, paceTarget: o.paceTarget, steps: o.plannedWorkouts.flatMap((w) => w.steps) }); return { status: 'success' }; } }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: true }) }));
// The trainees here chose to hear it; the rule itself is in paceAlertsPerson.test.ts.
vi.mock('@/lib/academy/pace-alerts', () => ({ paceAlertsFor: async (a: { is_academy?: boolean | null }) => !!a.is_academy }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => ({}), notifyAthletes: async (l: Array<{ athleteId: string; kind: string; url?: string }>) => { told.push(...l.map((x) => x.athleteId)); notes.push(...l); return l.map((x) => ({ status: 'fulfilled', value: did[x.athleteId] ?? { subscriptions: 1, delivered: 1 } })); } }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => undefined }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => undefined }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {}, ParseTimeoutError: class extends Error {} }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'coach', isStaff: true } }) }));

const S = await import('@/lib/plan-builder/server');
const { foldNotes, unifyPacks } = await import('@/lib/plan-builder/from-packs');
const { draftVersionOf } = await import('@/lib/plan-builder/draft-version');
const { clearYouthCache } = await import('@/lib/youth/world');
const weekRoute = await import('@/app/api/plan-builder/weeks/[week]/route');
const publishRoute = await import('@/app/api/plan-builder/weeks/[week]/publish/route');

const W = '2026-12-27', NEXT = '2027-01-03';
const step = (o: Record<string, unknown> = {}) => ({ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'pace', ...o });
const lanes = (p: number, notes?: string) => step({ targetPaceMinPerKm: p, targetPaceMaxPerKm: p, group2Pace: { min: p + 10, max: p + 10 }, group3Pace: { min: p + 20, max: p + 20 }, ...(notes ? { notes } : {}) });
const FLAT = { workouts: [
  { dayOfWeek: 0, name: 'ראשון', steps: [lanes(255, '4:15 (4:25) ((4:35)) ג׳ל')] },
  { dayOfWeek: 2, name: 'שלישי', steps: [step({ notes: 'חימום', targetType: 'no_target' }), step({ type: 'interval', repeatCount: 4, repeatSteps: [lanes(200, 'חזק'), step({ type: 'rest', targetType: 'no_target' })] })] },
  { dayOfWeek: 4, name: 'חמישי', steps: [step({ targetPaceMinPerKm: 300, targetPaceMaxPerKm: 330, notes: '5:00-5:30 קל' })] },
] } as never;
const GROUPED = splitIntoGroups(FLAT);
const DIFFER = { ...GROUPED, group3: { workouts: GROUPED.group3.workouts.slice(0, 2) } };

const P1 = 'p1', P2 = 'p2-also-trainee', P3 = 'p3', ACAD = 'academy-only', NOGROUP = 'no-group', NOWATCH = 'pack-no-watch';

// Before the days of the week: a club week is sent from today on.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });
beforeEach(() => {
  clearYouthCache();
  sent.length = 0; told.length = 0; notes.length = 0; for (const k of Object.keys(did)) delete did[k];
  db = createMemoryDb({
    schema: {
      weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at'],
      plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
      athletes: ['id', 'name', 'status', 'garmin_auth', 'has_garmin', 'is_academy', 'group_id', 'notification_prefs', 'is_test_account', 'is_youth'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'], workout_deliveries: ['id', 'plan_id', 'athlete_id', 'status'],
    },
  });
  const g = (id: string, n: number, goal: string) => db.tables.groups.push({ id, coach_id: COACH_ID, name: `קבוצה ${n}`, pace_profile: { marathonGoal: goal }, created_at: `2026-01-0${n}` });
  g('g1', 1, 'SUB 2:30'); g('g2', 2, 'SUB 2:35'); g('g3', 3, 'SUB 2:45');
  const a = (id: string, group_id: string | null, o: Record<string, unknown> = {}) => db.tables.athletes.push({ id, name: id, status: 'active', garmin_auth: {}, is_academy: false, group_id, notification_prefs: { plan_ready: true }, ...o });
  a(P1, 'g1'); a(P2, 'g2', { is_academy: true }); a(P3, 'g3'); a(ACAD, null, { is_academy: true }); a(NOGROUP, null); a(NOWATCH, 'g1', { garmin_auth: null });
});

const publish = async (body: unknown = FLAT, week = W) => S.publishVersion(db.client, await S.saveDraft(db.client, week, body as never, 'coach'), S.defaultOpts({ overwriteWatch: true }), 'coach');
const club = () => db.tables.weekly_plans.find((p) => !p.athlete_id)!;
/** The web planner's save of a sent week (POST /api/plans): the row, then its recorded version. */
async function webPlanner(parsed: unknown, week = W) {
  const id = uid();
  db.tables.weekly_plans.push({ id, coach_id: COACH_ID, athlete_id: null, week_start_date: week, parsed_workouts: parsed, status: 'pushed', created_at: '2026-12-20' });
  await S.recordLegacyPlanWrite(db.client, { weekStart: week, parsed, status: 'pushed', planId: id, kind: 'pwa' });
}
const paces = (body: unknown) => ([1, 2, 3] as const).map((n) => splitIntoGroups(body as never)[`group${n}`].workouts[0].steps[0].targetPaceMinPerKm);

// Row 152 (switch `week_watches_all_packs`): a week that is up without the watches, and the watches are added.
describe('the watches added to a week that is up', () => {
  const THIRD = JSON.parse(JSON.stringify(FLAT).replace(/"group3Pace":\{"min":275,"max":275\}/, '"group3Pace":{"min":280,"max":280}'));
  const go = async (body: unknown, o: Record<string, unknown>) => S.publishVersion(db.client, await S.saveDraft(db.client, W, body as never, 'coach'), S.defaultOpts(o), 'coach');
  const setUp = (on: boolean) => {
    db.tables.feature_enablements = on ? [{ feature: 'week_watches_all_packs', scope_type: 'club', scope_id: '*', enabled: true }] : [];
    db.tables.workout_deliveries = [];
  };
  const add = async () => { sent.length = 0; told.length = 0; return go(THIRD, { push: true }); };
  const got = () => sent.map((x) => x.who).sort();
  const delivered = (who: string, status = 'success') => db.tables.workout_deliveries.push({ id: uid(), plan_id: club().id, athlete_id: who, status });
  const state = async () => (await weekRoute.GET(new Request('http://x/w') as never, { params: Promise.resolve({ week: W }) })).json();

  it('off: as it was, no watch gets it', async () => {
    setUp(false); await go(FLAT, { push: false }); expect(sent).toEqual([]);
    await add(); expect(got()).toEqual([]);
  });

  it('on: every pack gets it, and only the pack that changed is told', async () => {
    setUp(true); await go(FLAT, { push: false });
    const r = await add();
    expect(got()).toEqual([P1, P2, P3].sort());
    expect([...new Set(told)]).toEqual([P3]);
    expect(r).toMatchObject({ pushed: 4, garmin: 3 });
  });

  it('on: the same week with only the watches added', async () => {
    setUp(true); await go(FLAT, { push: false }); sent.length = 0;
    await go(FLAT, { push: true });
    expect(got()).toEqual([P1, P2, P3].sort());
  });

  it('on: a week the watches have already stays as it was, whichever door sent it', async () => {
    setUp(true); await go(FLAT, { push: true }); await add(); expect(got()).toEqual([]);
    db.tables.weekly_plan_versions.length = 0; db.tables.weekly_plans.length = 0; db.tables.plan_push_status.length = 0;
    await go(FLAT, { push: false });
    for (const who of [P1, P2, P3]) delivered(who);
    expect(await state()).not.toHaveProperty('noWatchHasWeek');
    await add(); expect(got()).toEqual([]);
  });

  it('on: one runner sent it to their own watch: everybody else still gets it, they do not get it twice', async () => {
    setUp(true); await go(FLAT, { push: false });
    delivered(P1); delivered(P2, 'failed');
    expect(await state()).toMatchObject({ noWatchHasWeek: true });
    await add(); expect(got()).toEqual([P2, P3].sort());
  });

  it("on: the pack that changed gets it also where a runner had it", async () => {
    setUp(true); await go(FLAT, { push: false }); delivered(P3);
    await add(); expect(got()).toEqual([P1, P2, P3].sort());
  });

  it('on: never an under-21, in a pack that changed or not', async () => {
    setUp(true); await go(FLAT, { push: false });
    for (const id of [P1, P3]) db.tables.athletes.find((a) => a.id === id)!.is_youth = true;
    await add(); expect(got()).toEqual([P2]);
  });

  it('on: not known who is under 21: as it was', async () => {
    setUp(true); await go(FLAT, { push: false });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const from = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = from(t) as never as Record<string, (...a: unknown[]) => unknown>;
      const eq = q.eq.bind(q);
      q.eq = (c, v) => { const r = eq(c, v); if (c === 'is_youth') Object.assign(r as object, { then: (ok: (x: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) }); return r; };
      return q;
    }) as never);
    expect(await state()).not.toHaveProperty('noWatchHasWeek');
    await add(); expect(got()).toEqual([]);
    vi.restoreAllMocks();
  });

  it("the week's state: says so only with the switch, and only until the watches got it", async () => {
    setUp(false); await go(FLAT, { push: false }); expect(await state()).not.toHaveProperty('noWatchHasWeek');
    setUp(true); expect(await state()).toMatchObject({ noWatchHasWeek: true });
    await add(); expect(await state()).not.toHaveProperty('noWatchHasWeek');
  });

  it('on: not known whether a watch has it: as it was', async () => {
    setUp(true); await go(FLAT, { push: false });
    delete (db.tables as Record<string, unknown>).workout_deliveries;
    await add(); expect(got()).toEqual([]);
  });
});

describe('who the club week reaches', () => {
  it('watches, push messages and counts are of pace groups 1–3 only', async () => {
    const r = await publish();
    expect(sent.map((x) => x.who).sort()).toEqual([P1, P2, P3].sort());
    expect([...new Set(told)].sort()).toEqual([P1, P2, P3, NOWATCH].sort());
    expect(r).toMatchObject({ notified: 4, pushed: 4 });
    expect(db.tables.plan_push_status.map((x) => x.athlete_id)).not.toContain(ACAD);
  });

  // "Next week's plan" was wrong for a week first published on its own Sunday.
  it('the push of a first publish names the week it is about', async () => {
    await publish();
    const first = notes.filter((n) => n.kind === 'plan_published') as unknown as Array<{ copy: (l: string) => { body: string } }>;
    expect([...new Set(first.map((n) => n.copy('he').body))]).toEqual(['התוכנית לשבוע של 27.12 עלתה']);
  });

  it('one publish, one message: "tell me when the plan is up" only for whoever the coach\'s message did not tell', async () => {
    const go = async (o: Record<string, unknown>) => { notes.length = 0; await S.publishVersion(db.client, await S.saveDraft(db.client, W, FLAT, 'coach'), S.defaultOpts(o), 'coach'); };
    const got = (kind: string) => notes.filter((n) => n.kind === kind).map((n) => n.athleteId).sort();
    db.tables.athletes.find((a) => a.id === P2)!.notification_prefs = { plan_ready: true, program: false }; // closed the plan messages
    did[P3] = { subscriptions: 1, delivered: 0 }; // quiet hours: no phone took it
    did[NOWATCH] = { subscriptions: 0, delivered: 0 }; // no phone: it is in their inbox
    await go({ notify: true });
    expect(got('plan_published')).toEqual([P1, P2, P3, NOWATCH].sort());
    expect(got('plan_ready')).toEqual([P2, P3].sort());
  });

  it('plan_ready_one_message: over quiet hours the inbox has it once, and nobody loses a message', async () => {
    db.tables.athletes.find((a) => a.id === P2)!.notification_prefs = { plan_ready: true, program: false }; // closed the plan messages: they see plan_ready alone
    db.tables.athletes.find((a) => a.id === NOWATCH)!.notification_prefs = {}; // did not ask
    const go = async () => { notes.length = 0; await S.publishVersion(db.client, await S.saveDraft(db.client, W, FLAT, 'coach'), S.defaultOpts({ notify: true }), 'coach'); };
    const ready = () => Object.fromEntries((notes as Array<{ athleteId: string; kind: string; pushOnly?: true }>).filter((n) => n.kind === 'plan_ready').map((n) => [n.athleteId, !!n.pushOnly]));
    const again = () => { db.tables.weekly_plan_versions = []; db.tables.weekly_plans = []; };
    for (const id of [P1, P2, P3]) did[id] = { subscriptions: 1, delivered: 0 };
    await go();
    expect(ready()).toEqual({ [P1]: false, [P2]: false, [P3]: false }); // off: as before
    again(); db.tables.feature_enablements = [{ feature: 'plan_ready_one_message', scope_type: 'club', scope_id: '*', enabled: true }] as never;
    did[P3] = { subscriptions: 1, delivered: 0, lost: true }; // nor did the inbox take it
    await go();
    expect(ready()).toEqual({ [P1]: true, [P2]: false, [P3]: false });
    expect(notes.filter((n) => n.kind === 'plan_published').map((n) => n.athleteId).sort()).toEqual([P1, P2, P3, NOWATCH].sort());
  });

  it('published without the coach\'s message: whoever asked is told, as before', async () => {
    await S.publishVersion(db.client, await S.saveDraft(db.client, W, FLAT, 'coach'), S.defaultOpts({ notify: false }), 'coach');
    expect(notes.map((n) => `${n.kind} ${n.athleteId}`).sort()).toEqual([P1, P2, P3, NOWATCH].map((id) => `plan_ready ${id}`).sort());
  });

  // WG-09. The home screen turns to the coming week on Saturday 20:00 (winter: 18:00Z); the app opens `week` as itself.
  it.each([
    ['Saturday 18:05: the new week, not the closing one', '2026-12-26T16:05:00Z', '/dashboard/program?week=2026-12-27'],
    ['Saturday 19:59: the same', '2026-12-26T17:59:00Z', '/dashboard/program?week=2026-12-27'],
    ['Saturday 20:00: it is on the home screen', '2026-12-26T18:00:00Z', '/dashboard'],
    ['Sunday morning: as before', '2026-12-27T06:00:00Z', '/dashboard'],
    ['in the middle of its own week: as before', '2026-12-30T10:00:00Z', '/dashboard'],
    ['in the middle of the week before: the new week', '2026-12-23T10:00:00Z', '/dashboard/program?week=2026-12-27'],
  ])('the message of a published week opens it. %s', async (_, now, url) => {
    vi.setSystemTime(new Date(now));
    db.tables.athletes.find((a) => a.id === P2)!.notification_prefs = { plan_ready: true, program: false };
    did[P3] = { subscriptions: 1, delivered: 0 };
    await publish();
    await S.publishVersion(db.client, await S.saveDraft(db.client, W, FLAT, 'coach', ACAD), S.defaultOpts({ notify: true }), 'coach');
    const links = (kind: string) => notes.filter((n) => n.kind === kind).map((n) => `${n.athleteId} ${n.url}`);
    expect(links('plan_published')).toEqual(expect.arrayContaining([P1, P2, P3, NOWATCH, ACAD].map((id) => `${id} ${url}`)));
    expect(links('plan_ready').length).toBeGreaterThan(0);
    expect(notes.every((n) => n.url === url)).toBe(true);
  });

  it('a changed week keeps the home screen: the app has no page of a week for that message', async () => {
    vi.setSystemTime(new Date('2026-12-26T16:05:00Z'));
    await publish(); notes.length = 0;
    await publish(JSON.parse(JSON.stringify(FLAT).replace('"durationValue":600', '"durationValue":900')));
    expect(notes.filter((n) => n.kind === 'plan_changed').map((n) => n.url)).toContain('/dashboard');
    expect(notes.every((n) => n.kind !== 'plan_changed' || n.url === '/dashboard')).toBe(true);
  });

  it('the confirm shows the same numbers', async () => {
    const { audience } = await (await weekRoute.GET(new Request('http://x/w') as never, { params: Promise.resolve({ week: W }) })).json();
    expect(audience).toEqual({ runners: 4, garmin: 3, academy: 1, packs: { 1: 2, 2: 1, 3: 1 } });
  });

  it('counted = sent to: a break or an injury still gets the week, whoever is not active is in neither', async () => {
    const more = (id: string, o: Record<string, unknown>) => db.tables.athletes.push({ id, name: id, status: 'active', garmin_auth: {}, is_academy: false, group_id: 'g1', notification_prefs: { plan_ready: true }, ...o });
    more('injured', { availability: 'injured' }); more('on-a-break', { availability: 'paused' });
    for (const status of ['removed', 'disconnected', 'paused', 'invited']) more(status, { status });
    const counts = await S.audience(db.client);
    const to = (await S.athletesForPush(db.client, null)) as Array<{ id: string; garmin_auth: unknown; is_academy: boolean; groupNo: number }>;
    const inPack = (all: typeof to, n: number) => all.filter((a) => a.groupNo === n).length;
    expect(to.map((a) => a.id).sort()).toEqual([P1, P2, P3, NOWATCH, 'injured', 'on-a-break'].sort());
    expect(counts).toEqual({ runners: to.length, garmin: to.filter((a) => a.garmin_auth).length, academy: to.filter((a) => a.is_academy).length, packs: counts.packs });
    // Each in the pack the send takes them in, and together they are everybody.
    expect(counts.packs).toEqual({ 1: inPack(to, 1), 2: inPack(to, 2), 3: inPack(to, 3) });
    expect(Object.values(counts.packs!).reduce((a, b) => a + b, 0)).toBe(counts.runners);
  });

  it("each on their own pack's paces, and no pace alarms on the club's week, the trainee in a pack included", async () => {
    await publish();
    const first = Object.fromEntries(sent.map((x) => [x.who, x.steps[0].targetPaceMinPerKm]));
    expect(first).toEqual({ [P1]: 255, [P2]: 265, [P3]: 275 });
    expect(sent.every((x) => !x.paceTarget && x.steps[0].groupPaces)).toBe(true);
  });

  it("a pack whose name has no number gets its own paces, by its goal (WG-16)", async () => {
    db.tables.groups.find((x) => x.id === 'g2')!.name = 'המהירים';
    await publish();
    expect(sent.find((x) => x.who === P2)!.steps[0].targetPaceMinPerKm).toBe(265);
  });

  it("a trainee's own week still reaches them, as written, with alarms", async () => {
    const d = await S.saveDraft(db.client, W, FLAT, 'coach', ACAD);
    await S.publishVersion(db.client, d, S.defaultOpts(), 'coach');
    expect(sent).toMatchObject([{ who: ACAD, paceTarget: true, steps: [{ targetPaceMinPerKm: 255 }, {}, {}, {}] }]);
    expect((await S.audience(db.client, ACAD)).runners).toBe(1);
  });

  it('the App Review demo group changes nobody: still packs 1–3 only', async () => {
    db.tables.groups.push({ id: 'g-demo', coach_id: COACH_ID, name: 'Review Demo', pace_profile: null, created_at: '2026-02-01' });
    db.tables.athletes.push({ id: 'reviewer', name: 'reviewer', status: 'active', garmin_auth: {}, is_academy: false, group_id: 'g-demo', notification_prefs: { plan_ready: true }, is_test_account: true });
    await publish();
    expect(sent.map((x) => x.who).sort()).toEqual([P1, P2, P3].sort());
    expect([...new Set(told)].sort()).toEqual([P1, P2, P3, NOWATCH].sort());
  });

  it('pace groups unclear: nobody is dropped on a guess, as in every other sender', async () => {
    db.tables.groups.pop();
    expect((await S.audience(db.client)).runners).toBe(6);
  });

  it("groups that can't be read: not sent, rather than sent to everyone", async () => {
    const d = await S.saveDraft(db.client, W, FLAT, 'coach');
    delete (db.tables as Record<string, unknown>).groups;
    await expect(S.publishVersion(db.client, d, S.defaultOpts(), 'coach')).rejects.toThrow();
    expect(sent).toEqual([]);
    expect(told).toEqual([]);
    expect(db.tables.weekly_plans).toEqual([]);
    expect(db.tables.weekly_plan_versions[0].state).toBe('draft');
  });

  it('not known which group is the review group: nothing is published or sent', async () => {
    const d = await S.saveDraft(db.client, W, FLAT, 'coach');
    const from = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = from(t);
      return t !== 'athletes' ? q : new Proxy(q, { get: (o, k) => k === 'select' ? (c: string) => (c === 'id, is_test_account' ? from('not_readable') : o).select(c) : Reflect.get(o, k) });
    }) as never);
    await expect(S.publishVersion(db.client, d, S.defaultOpts({ overwriteWatch: true }), 'coach')).rejects.toBeTruthy();
    expect(sent).toEqual([]);
    expect(told).toEqual([]);
    expect(db.tables.weekly_plans).toEqual([]);
    expect(db.tables.weekly_plan_versions[0].state).toBe('draft');
  });

  it.each(['groups', 'athletes'])('%s can be read before the week is written and not after: it still reaches everyone', async (table) => {
    const from = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => from(t === table && db.tables.weekly_plans.length ? 'not_readable' : t)) as never);
    // The opt-in "the plan is ready" message reads its own list of members, and is not what this is about.
    expect(await publish()).toMatchObject({ notified: 4, pushed: 4 });
    expect(sent.map((x) => x.who).sort()).toEqual([P1, P2, P3].sort());
    expect([...new Set(told)].sort()).toEqual([P1, P2, P3, NOWATCH].sort());
  });

  it("the members can't be read: not published, and the draft that was taken is a draft again", async () => {
    const d = await S.saveDraft(db.client, W, FLAT, 'coach');
    const from = db.client.from.bind(db.client);
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => from(t === 'athletes' ? 'not_readable' : t)) as never);
    await expect(S.publishVersion(db.client, d, S.defaultOpts(), 'coach', draftVersionOf(d))).rejects.toThrow();
    expect([sent, told, db.tables.weekly_plans]).toEqual([[], [], []]);
    expect(db.tables.weekly_plan_versions[0].state).toBe('draft');
  });

  it('a retry by hand or on the tick does not reach them either, and stops being due', async () => {
    await publish();
    const v = db.tables.weekly_plan_versions[0].id;
    sent.length = 0;
    db.tables.plan_push_status.push({ athlete_id: ACAD, version_id: v, state: 'backoff', retry_at: '2026-01-01T00:00:00Z', attempts: 1 });
    await S.runScheduledPlanPublishes(db.client);
    expect(sent).toEqual([]);
    expect(db.tables.plan_push_status.find((x) => x.athlete_id === ACAD)).toMatchObject({ state: 'skipped', error_code: 'not-in-pace-group', retry_at: null });
  });
});

describe('a web-planner week in the builder', () => {
  it('opens with every pack, and an edit published from it keeps them', async () => {
    await webPlanner(GROUPED);
    const { published } = await S.weekState(db.client, W, 'coach');
    expect(paces(published!.body)).toEqual([255, 265, 275]);
    const edited = structuredClone(published!.body);
    edited.workouts[2].steps[0].durationValue = 1800;
    await publish(edited);
    const now = splitIntoGroups(club().parsed_workouts);
    for (const k of ['group1', 'group2', 'group3'] as const) {
      expect(now[k].workouts[0].steps).toEqual(GROUPED[k].workouts[0].steps);
      expect(now[k].workouts[1].steps).toEqual(GROUPED[k].workouts[1].steps);
      expect(now[k].workouts[2].steps[0].durationValue).toBe(1800);
    }
  });

  it('one recorded before this (pack 1 only) is read with its plan row', async () => {
    await webPlanner(GROUPED);
    db.tables.weekly_plan_versions[0].body = GROUPED.group1;
    expect(paces((await S.publishedFor(db.client, W))!.body)).toEqual([255, 265, 275]);
    await S.retryPush(db.client, db.tables.weekly_plan_versions[0].id, [P3]);
    expect(sent).toMatchObject([{ who: P3, steps: [{ targetPaceMinPerKm: 275 }, {}, {}, {}] }]);
  });

  it('unpublishing changes the status only', async () => {
    await webPlanner(GROUPED);
    expect(await S.unpublish(db.client, W)).toBe(true);
    expect(club()).toMatchObject({ status: 'draft', parsed_workouts: GROUPED });
  });

  it('copied to next week with every pack; as a trainee\'s seed, their own pack\'s', async () => {
    await webPlanner(GROUPED);
    expect(paces((await S.copyLastWeek(db.client, NEXT, 'coach'))!.body)).toEqual([255, 265, 275]);
    // In the academy and in a pack. In the academy alone: the club's week is no start (R89-01).
    expect((await S.weekState(db.client, W, 'coach', ACAD)).draft).toBeNull();
    const seed = (await S.weekState(db.client, W, 'coach', P2)).draft!;
    expect(seed.body.workouts[0].steps[0]).toMatchObject({ targetPaceMinPerKm: 265, notes: '4:25 ג׳ל' });
    expect(seed.body.workouts[0].steps[0].group2Pace).toBeUndefined();
  });

  it('packs that are not one week: refused with a reason, nothing lost', async () => {
    await webPlanner(DIFFER);
    const put = await weekRoute.PUT(new Request('http://x/w', { method: 'PUT', body: JSON.stringify({ body: FLAT }) }) as never, { params: Promise.resolve({ week: W }) });
    expect(put.status).toBe(422);
    expect(await put.json()).toMatchObject({ code: 'packs_differ', error: expect.stringMatching(/[א-ת]/) });
    await expect(S.copyLastWeek(db.client, NEXT, 'coach')).rejects.toMatchObject({ code: 'packs_differ' });
    const draft = { id: uid(), week_start: W, version: 9, state: 'draft', body: FLAT, plan_id: null, athlete_id: null };
    db.tables.weekly_plan_versions.push(draft);
    await expect(S.publishVersion(db.client, draft as never, S.defaultOpts(), 'coach')).rejects.toMatchObject({ code: 'packs_differ' });
    expect(club().parsed_workouts).toEqual(DIFFER);
    expect(sent).toEqual([]);
  });

  it('a week not sent yet can still be replaced from the builder', async () => {
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: W, parsed_workouts: DIFFER, status: 'draft', created_at: 'x' });
    await expect(publish()).resolves.toMatchObject({ pushed: 4 });
  });
});

/** The app says it can ask (`asksBeforeReplace`); a week the website holds per pack and nobody sent is not replaced without a yes. */
describe('a website week that was not sent', () => {
  /** The web planner's "save as draft": the row alone, no version, so the builder shows an empty week. */
  const webDraft = (parsed: unknown) => { db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: W, parsed_workouts: parsed, status: 'draft', created_at: 'x' }); };
  const save = async (over: object = {}) => {
    const r = await weekRoute.PUT(new Request('http://x/w', { method: 'PUT', body: JSON.stringify({ body: FLAT, ...over }) }) as never, { params: Promise.resolve({ week: W }) });
    return { status: r.status, body: await r.json() };
  };

  it.each([['three different weeks', DIFFER], ['one week at three paces', GROUPED]])('an app that can ask is told first (%s), and nothing is saved', async (_n, parsed) => {
    webDraft(parsed);
    expect(await save({ asksBeforeReplace: true })).toEqual({ status: 409, body: { error: expect.stringMatching(/[א-ת]/), code: 'unsent_week', week: W, packs: [1, 2, 3] } });
    expect(db.tables.weekly_plan_versions).toEqual([]);
    expect(club()).toMatchObject({ status: 'draft', parsed_workouts: parsed });
  });

  it('the coach said yes: saved, published, and not asked again on the next save', async () => {
    webDraft(DIFFER);
    expect((await save({ asksBeforeReplace: true, replaceUnsent: true })).status).toBe(200);
    expect((await save({ asksBeforeReplace: true })).status).toBe(200);
    await S.publishVersion(db.client, (await S.draftFor(db.client, W))!, S.defaultOpts(), 'coach');
    expect(club().status).toBe('pushed');
  });

  /** The draft was saved first, the website's week after it: no save is left to ask. */
  const publishNow = async (over: object = {}) => {
    const r = await publishRoute.POST(new Request('http://x/p', { method: 'POST', body: JSON.stringify({ mode: 'now', ...over }) }) as never, { params: Promise.resolve({ week: W }) });
    return { status: r.status, body: await r.json() };
  };
  const LATER = new Date(Date.now() + 3 * 86400_000).toISOString();

  it.each([['now', {}], ['later', { mode: 'scheduled', publishAt: LATER }]])('a publish (%s) of an older draft asks too, and the website week stays', async (_n, when) => {
    await save();
    webDraft(DIFFER);
    expect(await publishNow({ ...when, asksBeforeReplace: true })).toMatchObject({ status: 409, body: { code: 'unsent_week', week: W, packs: [1, 2, 3] } });
    expect(club()).toMatchObject({ status: 'draft', parsed_workouts: DIFFER });
    expect(db.tables.weekly_plan_versions).toMatchObject([{ state: 'draft' }]);
    expect(sent).toEqual([]);
  });

  it('a publish from an app that is out, or after a yes, goes out and replaces it', async () => {
    for (const over of [{}, { asksBeforeReplace: true, replaceUnsent: true }]) {
      db.tables.weekly_plans.length = 0; db.tables.weekly_plan_versions.length = 0;
      await save();
      webDraft(DIFFER);
      expect((await publishNow(over)).status).toBe(200);
      expect(club().status).toBe('pushed');
      expect(club().parsed_workouts).not.toEqual(DIFFER);
    }
  });

  it('a yes at the save is not asked for again at the publish', async () => {
    webDraft(DIFFER);
    await save({ asksBeforeReplace: true, replaceUnsent: true });
    expect((await publishNow({ asksBeforeReplace: true })).status).toBe(200);
  });

  it('copy last week asks the same', async () => {
    await webPlanner(GROUPED, W);
    db.tables.weekly_plans.push({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: NEXT, parsed_workouts: DIFFER, status: 'draft', created_at: 'x' });
    await expect(S.copyLastWeek(db.client, NEXT, 'coach', null, undefined, undefined, { asksBeforeReplace: true })).rejects.toMatchObject({ code: 'unsent_week', week: NEXT });
    await expect(S.copyLastWeek(db.client, NEXT, 'coach')).resolves.toBeTruthy();
  });

  it('nobody is asked about a week of one list, a sent one, or one taken back that the builder shows whole', async () => {
    webDraft(FLAT);
    expect((await save({ asksBeforeReplace: true })).status).toBe(200);
    db.tables.weekly_plans.length = 0; db.tables.weekly_plan_versions.length = 0;
    await webPlanner(GROUPED);
    expect((await save({ asksBeforeReplace: true })).status).toBe(200);
    db.tables.weekly_plans.length = 0; db.tables.weekly_plan_versions.length = 0;
    await webPlanner(GROUPED);
    await S.unpublish(db.client, W);
    expect((await save({ asksBeforeReplace: true })).status).toBe(200);
  });

  /** The website keeps one row per club week: the next save there is written over it, with the same id. */
  const webSaves = (parsed: unknown) => { Object.assign(club(), { parsed_workouts: parsed, status: 'draft' }); };
  const OTHER = { ...DIFFER, group2: { workouts: GROUPED.group2.workouts.slice(0, 1) } };
  const asks = { status: 409, body: { code: 'unsent_week', packs: [1, 2, 3] } };

  it('a yes is about the week that was seen: another one stored in the same row is asked about', async () => {
    webDraft(DIFFER);
    await save({ asksBeforeReplace: true, replaceUnsent: true });
    webSaves(OTHER);
    expect(await save({ asksBeforeReplace: true })).toMatchObject(asks);
    expect(await publishNow({ asksBeforeReplace: true })).toMatchObject(asks);
    expect(club()).toMatchObject({ status: 'draft', parsed_workouts: OTHER });
  });

  it('a yes ends when its draft goes out: the same week stored again is asked about', async () => {
    webDraft(DIFFER);
    await save({ asksBeforeReplace: true, replaceUnsent: true });
    await publishNow({ asksBeforeReplace: true });
    webSaves(DIFFER);
    expect(await save({ asksBeforeReplace: true })).toMatchObject(asks);
  });

  it('a week taken back and then changed on the website is asked about', async () => {
    await webPlanner(GROUPED);
    await S.unpublish(db.client, W);
    const changed = structuredClone(GROUPED);
    changed.group1.workouts[2].name = changed.group2.workouts[2].name = changed.group3.workouts[2].name = 'ארוכה';
    webSaves(changed);
    expect(await save({ asksBeforeReplace: true })).toMatchObject(asks);
  });
});

describe('last week, copied', () => {
  it('two sent rows of one week: the newest', async () => {
    const row = (created_at: string, parsed_workouts: unknown) => ({ id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: W, parsed_workouts, status: 'pushed', created_at });
    db.tables.weekly_plans.push(row('2026-12-20', { workouts: [] }), row('2026-12-21', FLAT));
    const draft = await S.copyLastWeek(db.client, NEXT, 'coach');
    expect(draft!.body.workouts).toHaveLength(3);
  });

  it("a trainee's week, not read: an error, never \"there is no week to copy\"", async () => {
    const from = db.client.from;
    vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      if (t !== 'weekly_plans') return from(t);
      const q: unknown = new Proxy({}, { get: (_o, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }).then(ok) : () => q) });
      return q;
    }) as never);
    await expect(S.copyLastWeek(db.client, NEXT, 'coach', P2)).rejects.toThrow('statement timeout');
  });
});

describe('folding three packs into one list', () => {
  it('gives every pack back exactly what it had', () => {
    const one = unifyPacks(GROUPED);
    expect(splitIntoGroups(one as never)).toEqual(GROUPED);
  });
  it('one list, a pack 1 only week, and nothing', () => {
    expect(unifyPacks(FLAT)).toBe(FLAT);
    expect(paces(unifyPacks({ group1: GROUPED.group1 }))).toEqual([255, 255, 255]);
    expect(unifyPacks({ ...GROUPED, group2: { workouts: [] } })).toBe('differ');
    for (const v of [null, {}, 'x']) expect(unifyPacks(v)).toBeNull();
  });
  it('notes: only the paces may differ', () => {
    expect(foldNotes('4:15-4:20 קל', '4:25-4:30 קל', '4:35-4:40 קל')).toBe('4:15-4:20 (4:25-4:30) ((4:35-4:40)) קל');
    expect(foldNotes('4:15 קל', '4:25 חזק', '4:35 קל')).toBeNull();
  });
});

// Ofer, 2.1.2027: the draft of a race day was saved as three workouts before the reader was fixed.
describe('a practice saved in parts', () => {
  const step = (type: string, o: object = {}) => ({ order: 1, type, durationType: 'open', ...o });
  const PARTS = { workouts: [
    { dayOfWeek: 5, name: 'שישי', partIndex: 1, partKind: 'warmup', steps: [step('warmup')] },
    { dayOfWeek: 5, name: 'תחרות', partIndex: 2, partKind: 'test', steps: [step('interval', { durationType: 'distance', durationValue: 10000 })] },
    { dayOfWeek: 5, name: 'שחרור', partIndex: 3, partKind: 'main', steps: [step('active', { notes: 'שחרור' })] },
  ] };
  const fridays = (body: unknown) => (body as { workouts: Array<{ dayOfWeek: number; steps: unknown[] }> }).workouts.filter((w) => w.dayOfWeek === 5).map((w) => w.steps.length);

  it('a draft reads, and goes out, as one workout of three steps', async () => {
    await S.saveDraft(db.client, W, PARTS as never, 'coach');
    const row = db.tables.weekly_plan_versions.at(-1)!;
    row.body = PARTS; // as it was saved before
    const state = await S.weekState(db.client, W, 'coach');
    expect(fridays(state.draft!.body)).toEqual([3]);
    await S.publishVersion(db.client, row as never, S.defaultOpts({ overwriteWatch: true }), 'coach');
    expect(fridays(club().parsed_workouts)).toEqual([3]);
  });
});
