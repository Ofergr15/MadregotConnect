// Item 145: the coming week's plan by Saturday 14:00 (switch coach_plan_deadline). The real rules, routes and publish over the
// memory database; only the phone, the watch and the session are fakes. Synthetic people.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

type Note = { athleteId: string; kind: string; url: string; copy: (l: string) => { title: string; body: string } };
let db: ReturnType<typeof createMemoryDb>;
let broken: (q: { table: string; op: string; filters: string[] }) => boolean = () => false;
const h = vi.hoisted(() => ({ notes: [] as unknown[], watch: [] as unknown[], lost: false, caller: {} as Record<string, unknown> }));
const notes = () => h.notes as Note[];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: unknown) => { h.watch.push(o); return { status: 'success' }; } }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async (n: unknown) => { if (h.lost) return { subscriptions: 0, delivered: 0, lost: true }; h.notes.push(n); return { subscriptions: 1, delivered: 1 }; }, notifyAthletes: async () => [] }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [], ROUTED_KIND_KEYS: new Set() }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => undefined }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => undefined }));
/** Null = the switch send_approval_gate was not read. */
const gate = vi.hoisted(() => ({ on: false as boolean | null }));
vi.mock('@/lib/notifications/send-approval-switch', () => ({ readApprovalSwitch: async () => gate.on }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: h.caller }), resolveVerifiedCaller: async () => ({ denied: null, caller: h.caller }) }));

const S = await import('@/lib/plan-builder/server');
const D = await import('@/lib/plan-builder/deadline');
const { loadDeadlineFacts, noPlanSaid, runPlanDeadlinePush } = await import('@/lib/plan-builder/deadline-server');
const { tickLedger } = await import('@/lib/cron/tick-ledger');
const route = await import('@/app/api/plan-builder/deadline/route');
const publishRoute = await import('@/app/api/plan-builder/weeks/[week]/publish/route');
const weekRoute = await import('@/app/api/plan-builder/weeks/[week]/route');
const config = await import('@/app/api/plan-builder/config/route');
const { clearYouthCache } = await import('@/lib/youth/world');
const { planDeadlineCopy } = await import('@/lib/notifications/catalog');

const W = '2027-01-03';
const FRI9 = '2027-01-01T07:00:00Z', FRI12 = '2027-01-01T10:05:00Z', FRI13 = '2027-01-01T11:00:00Z', SAT15 = '2027-01-02T13:00:00Z';
const SAT18 = '2027-01-02T16:00:00.000Z';
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const flag = (on: boolean) => { db.tables.feature_enablements = [{ feature: 'coach_plan_deadline', scope_type: 'club', scope_id: '*', enabled: on }]; };
const person = (id: string, o: object = {}) => db.tables.athletes.push({ id, name: `name-${id}`, email: `${id}@example.com`, coach_id: COACH_ID, status: 'active', approved: true, role: 'runner', extra_roles: [], garmin_auth: null, is_academy: false, academy_coach_id: null, group_id: null, notification_prefs: {}, availability: 'active', is_test_account: false, birth_date: '1990-01-01', ...o });
const trainee = (id: string, coach: string | null, o: object = {}) => person(id, { is_academy: true, academy_coach_id: coach, ...o });
const version = (who: string | null, state: string, publish_at: string | null = null, id = `v-${who}-${state}`) => db.tables.weekly_plan_versions.push({ id, week_start: W, athlete_id: who, version: 1, state, publish_at, body: { workouts: [] }, source: {}, plan_id: null });
const plan = (name = 'טמפו', dayOfWeek = 2) => ({ workouts: [{ dayOfWeek, name, distanceMinKm: 10, distanceMaxKm: 10, steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'no_target' }] }] }) as never;
const as = (id: string, role: string, o: object = {}) => { h.caller = { athleteId: id, role, roles: [role], isStaff: true, isSuperUser: false, ...o }; };
const card = async () => (await (await route.GET(new NextRequest('http://x/api/plan-builder/deadline'))).json()).card;
const failed: string[] = [];
const push = (iso: string) => { at(iso); return runPlanDeadlinePush(db.client, new Date(), tickLedger(db.client, (s) => failed.push(s)), (s) => failed.push(s)); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(FRI12) });
  h.notes.length = 0; h.watch.length = 0; h.lost = false; failed.length = 0; clearYouthCache(); broken = () => false;
  db = createMemoryDb({
    schema: {
      weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at'],
      plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
      athletes: ['id', 'coach_id', 'name', 'email', 'status', 'approved', 'role', 'extra_roles', 'is_super_user', 'garmin_auth', 'is_academy', 'is_youth', 'birth_date', 'academy_track', 'academy_intake', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec', 'group_id', 'notification_prefs', 'is_test_account', 'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason', 'removed_at'],
      academy_trainee_coaches: ['athlete_id', 'coach_id', 'since', 'created_at'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
      scheduled_notifications: ['id', 'kind', 'title_he', 'title_en', 'body_he', 'body_en', 'url', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'created_at'],
      workout_deliveries: ['id', 'plan_id'], activity_plan_matches: ['weekly_plan_id', 'workout_key'], app_settings: ['key', 'value', 'updated_at'],
    },
    unique: { scheduled_notifications: [['id']], app_settings: [['key']] },
    fail: (q) => (broken(q) ? { code: '57014', message: 'timeout' } : null),
  });
  db.client.rpc = async () => ({ data: true, error: null });
  person('club', { role: 'coach' }); person('ann', { role: 'academy_coach' }); person('ben', { role: 'academy_coach' });
  person('boss', { role: 'admin' }); person('head', { role: 'academy_manager' }); person('gone', { role: 'academy_coach', status: 'inactive' });
  trainee('t1', 'ann'); trainee('t2', 'ann'); trainee('t3', 'ben'); trainee('t4', null);
  flag(true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('when', () => {
  it.each([
    ['Thursday', '2026-12-31T12:00:00Z', null],
    ['Friday 00:10', '2026-12-31T22:10:00Z', { week: W, early: true, late: false }],
    ['Friday 12:05', FRI12, { week: W, early: false, late: false }],
    ['Saturday 13:59', '2027-01-02T11:59:00Z', { week: W, late: false }],
    ['Saturday 14:00', '2027-01-02T12:00:00Z', { week: W, late: true }],
    ['Saturday 23:59', '2027-01-02T21:59:00Z', { week: W, late: true }],
    ['Sunday 00:00', '2027-01-02T22:00:00Z', null],
    // Summer time: 14:00 is 11:00Z.
    ['a Saturday in summer', '2027-07-03T11:00:00Z', { week: '2027-07-04', deadline: '2027-07-03T11:00:00.000Z', usual: '2027-07-03T15:00:00.000Z', late: true }],
  ])('%s', (_n, iso, want) => (want ? expect(D.deadlineWindow(new Date(iso))).toMatchObject(want) : expect(D.deadlineWindow(new Date(iso))).toBeNull()));
});

describe('the push on Friday at 12:00', () => {
  it('each coach who owes hears once, with what is theirs and no names; the managers and the runners hear nothing', async () => {
    expect(await push(FRI12)).toEqual([`planDeadline ${W} → 3`]);
    expect(notes().map((n) => [n.athleteId, n.kind, n.url]).sort()).toEqual([
      ['ann', 'plan_deadline', '/dashboard/academy'], ['ben', 'plan_deadline', '/dashboard/academy'], ['club', 'plan_deadline', `/dashboard/week?week=${W}`]]);
    const of = (id: string) => notes().find((n) => n.athleteId === id)!.copy('he');
    expect(of('ann')).toEqual({ title: 'להזין את התוכנית לשבוע של 3.1', body: 'עד מחר, שבת, ב־14:00. חסר: 2 מתאמנים.' });
    expect(of('ben').body).toBe('עד מחר, שבת, ב־14:00. חסר: השבוע של מתאמן אחד.');
    expect(of('club').body).toBe('עד מחר, שבת, ב־14:00. חסר: השבוע של הדבוקות.');
    await push('2027-01-01T10:10:00Z');
    expect(notes()).toHaveLength(3);
  });
  it('both owed = one message; and it says no hour of going out to the runners', () => {
    expect(planDeadlineCopy('he', { week: W, club: true, trainees: 5 }).body).toBe('עד מחר, שבת, ב־14:00. חסר: השבוע של הדבוקות, 5 מתאמנים.');
    for (const l of ['he', 'en']) expect(planDeadlineCopy(l, { week: W, club: true, trainees: 5 }).body).not.toContain('18');
  });
  it('published and timed are entered; a draft, a missed hour and a week that was taken down are not', async () => {
    version(null, 'scheduled', SAT18); version('t1', 'published'); version('t2', 'draft');
    db.tables.weekly_plans.push({ id: 'p3', coach_id: COACH_ID, athlete_id: 't3', week_start_date: W, status: 'pushed', parsed_workouts: { workouts: [] } });
    await push(FRI12);
    expect(notes().map((n) => n.athleteId)).toEqual(['ann']);
    expect(D.entryOf([{ state: 'scheduled', publish_at: '2026-12-31T00:00:00Z' }], [], ['pushed'], new Date(FRI12)).state).toBe('draft');
    expect(D.entryOf([{ state: 'unpublished', publish_at: null }], ['draft'], ['pushed'], new Date(FRI12)).state).toBe('draft');
  });
  it('a race a runner wrote is not a week', async () => {
    version(null, 'published'); version('t3', 'published'); version('t2', 'published');
    db.tables.weekly_plans.push({ id: 'p1', coach_id: COACH_ID, athlete_id: 't1', week_start_date: W, status: 'pushed', parsed_workouts: { manual: true, workouts: [] } });
    await push(FRI12);
    expect(notes().map((n) => n.athleteId)).toEqual(['ann']);
  });
  it('injured, on a break, a test account: not asked for; a coach who left is not told', async () => {
    version(null, 'published');
    for (const t of db.tables.athletes) {
      if (t.id === 't1') t.availability = 'injured';
      if (t.id === 't2') t.is_test_account = true;
      if (t.id === 't3') t.academy_coach_id = 'gone';
    }
    expect(await push(FRI12)).toEqual([]);
    const f = await loadDeadlineFacts(db.client, W, new Date());
    expect(f.trainees.map((t) => [t.id, t.coachIds])).toEqual([['t3', []], ['t4', []]]);
  });
  it('another hour, the switch off, "no plan this week": nothing', async () => {
    await push(FRI9); await push(FRI13); await push(SAT15);
    flag(false); await push(FRI12);
    flag(true); as('boss', 'admin'); at(FRI9);
    expect((await route.PUT(new NextRequest('http://x', { method: 'PUT', body: JSON.stringify({ week: W, off: true }) }))).status).toBe(200);
    await push(FRI12);
    expect(notes()).toEqual([]);
  });
  it('a coach is away and somebody covers: who covers hears, the coach does not; under 21 and the packs stay as they are', async () => {
    const cover = (on: boolean) => { flag(true); db.tables.feature_enablements.push({ feature: 'coach_cover', scope_type: 'club', scope_id: '*', enabled: on });
      db.tables.app_settings = [{ key: 'academy_coach_cover', value: JSON.stringify([{ coachId: 'ann', byId: 'ben', from: '2026-12-31', to: '2027-01-05', setBy: 'boss', setAt: '2026-12-30T10:00:00Z' }]) }]; };
    const heard = () => Object.fromEntries(notes().map((n) => [n.athleteId, n.copy('he').body]));
    cover(true); await push(FRI12);
    expect(Object.keys(heard()).sort()).toEqual(['ben', 'club']);
    expect(heard().ben).toContain('3 מתאמנים'); expect(heard().ben).toContain('בהחלפה'); expect(heard().club).not.toContain('בהחלפה');
    // One of their own is in it: it stays in their list when the cover ends.
    const note = () => notes().find((n) => n.athleteId === 'ben')!;
    expect(note()).not.toHaveProperty('coverTo');
    // Only trainees of the cover: it leaves with the last day.
    h.notes.length = 0; db.tables.scheduled_notifications = []; version('t3', 'scheduled', SAT18);
    await push(FRI12); expect(note()).toMatchObject({ coverTo: '2027-01-05' }); expect(heard().ben).toContain('2 מתאמנים');
    h.notes.length = 0; db.tables.weekly_plan_versions = [];
    // Under 21: nobody covers, their coach hears.
    h.notes.length = 0; db.tables.scheduled_notifications = []; db.tables.athletes.find((a) => a.id === 't1')!.is_youth = true;
    await push(FRI12); expect(heard().ann).toContain('מתאמן אחד'); expect(heard().ann).not.toContain('בהחלפה'); expect(heard().ben).toContain('2 מתאמנים');
    h.notes.length = 0; db.tables.scheduled_notifications = []; cover(false);
    await push(FRI12); expect(Object.keys(heard()).sort()).toEqual(['ann', 'ben', 'club']); expect(heard().ben).not.toContain('בהחלפה');
  });
  it('a push that reached nobody is tried again', async () => {
    h.lost = true; await push(FRI12); expect(failed.length).toBeGreaterThan(0);
    h.lost = false; await push('2027-01-01T10:10:00Z');
    expect(notes()).toHaveLength(3);
  });
  it.each(['weekly_plans', 'weekly_plan_versions', 'athletes', 'academy_trainee_coaches', 'app_settings'])('%s not read: nobody is told, and the next run tells', async (table) => {
    broken = (q) => q.table === table;
    await push(FRI12).catch(() => {});
    expect(notes()).toEqual([]);
    broken = () => false;
    await push('2027-01-01T10:10:00Z');
    expect(notes()).toHaveLength(3);
  });
});

describe('the card', () => {
  it('a coach of trainees: their own by name, from Friday 12:00', async () => {
    as('ann', 'academy_coach'); version('t2', 'draft');
    expect(await card()).toMatchObject({ week: W, view: 'coach', late: false, done: false, club: null, mayOff: false, coaches: [], trainees: { done: 0, total: 2, missing: [{ id: 't1', name: 'name-t1', draft: false }, { id: 't2', name: 'name-t2', draft: true }] } });
    at(FRI9);
    expect(await card()).toBeNull();
  });
  it("the club's coach: the packs' week and no trainee; timed says when", async () => {
    as('club', 'coach');
    expect(await card()).toMatchObject({ club: { state: 'none' }, trainees: null, done: false });
    version(null, 'scheduled', SAT18);
    expect(await card()).toMatchObject({ club: { state: 'timed', at: SAT18 }, done: true, outAt: SAT18 });
    at(SAT15);
    expect(await card()).toBeNull();
  });
  it('late and missing: still there, and says so', async () => {
    as('ann', 'academy_coach'); at(SAT15);
    expect(await card()).toMatchObject({ late: true, done: false });
    as('boss', 'admin');
    expect((await card()).coaches[0].missing.map((m: { name: string }) => m.name)).toEqual(['name-t1', 'name-t2']);
  });
  it('a manager: by coach, counts and no trainee names, from Friday morning; the academy manager without the packs', async () => {
    as('boss', 'admin'); at(FRI9); version('t3', 'published');
    const c = await card();
    expect(c).toMatchObject({ view: 'manager', mayOff: true, club: { state: 'none' }, trainees: null, noCoach: 1, coaches: [{ id: 'ann', name: 'name-ann', done: 0, total: 2 }, { id: 'ben', name: 'name-ben', done: 1, total: 1 }] });
    expect(JSON.stringify(c)).not.toContain('name-t');
    as('head', 'academy_manager');
    expect(await card()).toMatchObject({ view: 'manager', mayOff: false, club: null });
  });
  it('off, a weekday, nothing of theirs: null; not read: an error and not "missing"', async () => {
    as('ann', 'academy_coach');
    at('2026-12-30T10:00:00Z'); expect(await card()).toBeNull();
    at(FRI12); flag(false); expect(await card()).toBeNull();
    flag(true); as('gone2', 'academy_coach'); expect(await card()).toBeNull();
    broken = (q) => q.table === 'weekly_plan_versions';
    expect((await route.GET(new NextRequest('http://x'))).status).toBeGreaterThanOrEqual(500);
  });
  it('"no plan this week": an admin alone, only the week on the card, and it can be taken back', async () => {
    const put = async (body: object) => (await route.PUT(new NextRequest('http://x', { method: 'PUT', body: JSON.stringify(body) }))).status;
    as('ann', 'academy_coach'); expect(await put({ week: W, off: true })).toBe(403);
    as('head', 'academy_manager'); expect(await put({ week: W, off: true })).toBe(403);
    as('boss', 'admin');
    expect(await put({ week: '2027-01-10', off: true })).toBe(409);
    expect(await put({ week: W })).toBe(400);
    expect(await put({ week: W, off: true })).toBe(200);
    expect(await card()).toMatchObject({ off: true });
    expect(await noPlanSaid(db.client, W)).toBe(true);
    as('ann', 'academy_coach'); expect(await card()).toBeNull();
    as('boss', 'admin'); expect(await put({ week: W, off: false })).toBe(200);
    expect(await card()).toMatchObject({ off: false });
    expect(await noPlanSaid(db.client, W)).toBe(false);
  });
});

describe('the academy home counts by the same deadline', () => {
  const home = async () => { const p = await (await import('@/lib/plan-builder/deadline-hub')).nextWeekDue(db.client, W, new Date()); return { hour: p.hour, t1: p.owes('t1'), t2: p.owes('t2') }; };
  it('on: 14:00, a timed week is in, "no plan this week" owes none; off: 20:00 as before', async () => {
    const { planPromise } = await import('@/lib/academy/service-promises');
    at(SAT15); version('t1', 'scheduled', SAT18); version('t2', 'draft');
    expect(await home()).toEqual({ hour: 14, t1: false, t2: true });
    expect([planPromise(W, false, new Date(), 14), planPromise(W, false, new Date())]).toEqual(['late', 'open']);
    flag(false); expect(await home()).toEqual({ hour: 20, t1: true, t2: true });
    flag(true); as('boss', 'admin');
    await route.PUT(new NextRequest('http://x', { method: 'PUT', body: JSON.stringify({ week: W, off: true }) }));
    expect(await home()).toEqual({ hour: 14, t1: false, t2: false });
  });
});

describe('the hour', () => {
  const P = { params: Promise.resolve({ week: W }) };
  const publish = async (body: object) => (await publishRoute.POST(new NextRequest('http://x', { method: 'POST', body: JSON.stringify(body) }), P)).json();
  const put = async (body: object) => { const r = await weekRoute.PUT(new NextRequest('http://x', { method: 'PUT', body: JSON.stringify(body) }), P); return { status: r.status, json: await r.json() }; };
  const row = () => db.tables.weekly_plan_versions.at(-1) as { state: string; publish_at: string | null; body: { workouts: Array<{ name: string }> }; source: Record<string, unknown> };
  beforeEach(() => { at('2026-12-31T12:00:00Z'); as('club', 'coach'); });

  it('the usual one is Saturday 18:00; off = Friday 20:00, as before', async () => {
    const cfg = async () => (await config.GET(new NextRequest('http://x'))).json();
    expect(await cfg()).toMatchObject({ defaultPublishWeekday: 6, defaultPublishHourIL: 18 });
    await S.saveDraft(db.client, W, plan(), 'club');
    expect(await publish({ mode: 'scheduled' })).toEqual({ scheduled: true, publishAt: SAT18 });
    flag(false);
    expect(await cfg()).toMatchObject({ defaultPublishWeekday: 5, defaultPublishHourIL: 20 });
    expect(await publish({ mode: 'scheduled' })).toEqual({ scheduled: true, publishAt: '2027-01-01T18:00:00.000Z' });
  });
  it.each([[false, undefined], [true, 'needed'], [null, 'unread']] as const)('send_approval_gate %s: the timed answer, the week and the card say %s', async (on, says) => {
    const { resetSendApprovalMemo } = await import('@/lib/notifications/send-approval');
    gate.on = on; resetSendApprovalMemo();
    try {
      const field = says ? { messageApproval: says } : {};
      await S.saveDraft(db.client, W, plan(), 'club');
      expect(await publish({ mode: 'scheduled' })).toEqual({ scheduled: true, publishAt: SAT18, ...field });
      const read = await (await weekRoute.GET(new NextRequest('http://x'), P)).json();
      expect(read.draft).toMatchObject({ state: 'scheduled', publish_at: SAT18 }); expect(read.messageApproval).toBe(says);
      at(FRI12);
      const c = await card();
      expect(c.outAt).toBe(SAT18); expect(c.messageApproval).toBe(says); expect('messageApproval' in c).toBe(!!says);
    } finally { gate.on = false; resetSendApprovalMemo(); }
  });
  it('a timed week the page asks to keep stays timed when it is saved again, with the new content, and goes out at its hour', async () => {
    await S.saveDraft(db.client, W, plan(), 'club');
    await publish({ mode: 'scheduled' });
    const r = await put({ body: plan('אחר'), keepTiming: true });
    expect(r.json.draft).toMatchObject({ state: 'scheduled', publish_at: SAT18 });
    expect(row()).toMatchObject({ state: 'scheduled', source: { timedBy: 'club' } });
    // The same save again after a lost answer.
    expect((await put({ body: plan('אחר'), keepTiming: true, draftVersion: 'old.0' })).status).toBe(200);
    at('2027-01-02T16:01:00Z');
    await S.runScheduledPlanPublishes(db.client, new Date());
    expect(row()).toMatchObject({ state: 'published', body: { workouts: [{ name: 'אחר' }] } });
  });
  describe('a trainee\'s timed week is looked at again at its hour', () => {
    const T1 = '11111111-1111-4111-8111-111111111111';
    const mine = () => db.tables.weekly_plan_versions.find((x) => x.athlete_id === T1) as unknown as { state: string; publish_at: string | null; source: Record<string, unknown> };
    const who = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
    const timed = async (coach = 'ann') => {
      trainee(T1, 'ann'); as(coach, 'academy_coach');
      await S.saveDraft(db.client, W, plan(), coach, T1);
      const v = mine(); Object.assign(v, { state: 'scheduled', publish_at: SAT18, publish_opts: { notify: true, push: true, overwriteWatch: false }, source: { ...v.source, timedBy: coach, timedFor: SAT18 } });
    };
    const clock = async () => { at('2027-01-02T16:01:00Z'); return S.runScheduledPlanPublishes(db.client, new Date()); };
    const out = () => db.tables.weekly_plans.filter((p) => p.athlete_id === T1).length;

    it('still theirs: it goes; a manager timed it: it goes', async () => {
      await timed(); await clock(); expect(mine().state).toBe('published'); expect(out()).toBe(1);
      db.tables.weekly_plan_versions = []; db.tables.weekly_plans = []; db.tables.athletes = db.tables.athletes.filter((a) => a.id !== T1);
      at('2026-12-31T12:00:00Z'); await timed('head'); await clock(); expect(mine().state).toBe('published');
    });
    it.each([
      ['removed', () => { who(T1).status = 'inactive'; }], ['left the academy', () => { who(T1).is_academy = false; }],
      ['has another coach now', () => { who(T1).academy_coach_id = 'ben'; }], ['the coach left', () => { who('ann').status = 'inactive'; }],
    ])('%s: nothing goes, and it is a draft that says so', async (_n, change) => {
      await timed(); change();
      expect(await clock()).toContain('planPublishStopped');
      expect(mine()).toMatchObject({ state: 'draft', publish_at: null, source: { lostHour: SAT18 } });
      expect(out()).toBe(0); expect(notes()).toEqual([]);
      await clock(); expect(mine().state).toBe('draft');
    });
    it.each([['timed by a coach', true], ['who timed it was not kept', false]])('an under-21 who left the academy: nothing goes; %s', async (_n, kept) => {
      await timed(); Object.assign(who(T1), { is_youth: true, is_academy: false });
      if (!kept) { delete mine().source.timedBy; delete mine().source.timedFor; }
      expect(await clock()).toContain('planPublishStopped');
      expect(mine()).toMatchObject({ state: 'draft', publish_at: null }); expect(out()).toBe(0); expect(notes()).toEqual([]);
    });
    it('the new coach times it again while it is looked at: their hour stands', async () => {
      const LATER = '2027-01-02T18:00:00.000Z';
      await timed(); who(T1).academy_coach_id = 'ben';
      let once = false;
      broken = (q) => { if (q.table === 'academy_trainee_coaches' && !once) { once = true; Object.assign(mine(), { publish_at: LATER, source: { ...mine().source, timedBy: 'ben', timedFor: LATER } }); } return false; };
      await clock(); expect(once).toBe(true);
      expect(mine()).toMatchObject({ state: 'scheduled', publish_at: LATER, source: { timedBy: 'ben' } }); expect(out()).toBe(0);
    });
    it('not read: it keeps its hour, and goes on the next run', async () => {
      await timed(); broken = (q) => q.table === 'academy_trainee_coaches'; who(T1).academy_coach_id = 'ben';
      await clock(); expect(mine()).toMatchObject({ state: 'scheduled', publish_at: SAT18 }); expect(out()).toBe(0);
      broken = () => false; who(T1).academy_coach_id = 'ann'; await clock(); expect(mine().state).toBe('published');
    });
    it('the switch off: as before', async () => {
      await timed(); flag(false); who(T1).academy_coach_id = 'ben'; await clock(); expect(mine().state).toBe('published');
    });
    describe.each([['off', false], ['on', true]])('who left, with the switch %s', (_s, on) => {
      const page = async () => { const r = await weekRoute.GET(new NextRequest(`http://x?athleteId=${T1}`), P); return { status: r.status, json: await r.json() }; };
      const removed = () => { who(T1).status = 'removed'; };
      /** As the undo leaves the row (undoMoveOf). */
      const undone = () => { Object.assign(who(T1), { is_academy: false, academy_coach_id: null }); };
      it.each([['removed from the club', removed], ['disconnected', () => { who(T1).status = 'disconnected'; }], ['no such person any more', () => { db.tables.athletes = db.tables.athletes.filter((a) => a.id !== T1); }], ['the move into the academy was undone', undone]])('%s: nothing goes, nobody is told, and coming back does not send it', async (_n, change) => {
        await timed(); flag(on); change();
        expect(await clock()).toEqual(['planPublishStopped']);
        expect(mine()).toMatchObject({ state: 'draft', publish_at: null, source: { lostHour: SAT18, left: { at: SAT18, by: 'ann' } } });
        expect([out(), notes(), db.tables.plan_push_status ?? []]).toEqual([0, [], []]);
        if (!who(T1)) trainee(T1, 'ann');
        Object.assign(who(T1), { status: 'active', is_academy: true, academy_coach_id: 'ann' });
        await clock(); expect(mine().state).toBe('draft'); expect(out()).toBe(0);
        // The week page says it, until the week is saved again.
        expect(await page()).toMatchObject({ status: 200, json: { notSentAt: SAT18, draft: { state: 'draft' } } });
        await S.saveDraft(db.client, W, plan('אחר'), 'ann', T1);
        expect('notSentAt' in (await page()).json).toBe(false);
      });
      it('while they are out: the refusal says the hour to the coach who timed it and to a manager, to no other coach, and nothing of the week', async () => {
        await timed(); flag(on); undone(); await clock();
        const says = async (id: string, role: string) => { as(id, role); return page(); };
        for (const [id, role] of [['ann', 'academy_coach'], ['head', 'academy_manager']]) {
          const r = await says(id, role);
          expect([id, r.status, r.json.notSentAt, 'draft' in r.json]).toEqual([id, 403, SAT18, false]);
        }
        const other = await says('ben', 'academy_coach');
        expect([other.status, 'notSentAt' in other.json]).toEqual([403, false]);
        as('ann', 'runner', { isStaff: false });
        expect('notSentAt' in (await page()).json).toBe(false);
      });
      it('the trainee was not read: not sent and not cancelled, and the next run asks again', async () => {
        await timed(); flag(on);
        broken = (q) => q.table === 'athletes';
        expect(await clock()).toEqual(['planPublishDeferred']);
        expect(mine()).toMatchObject({ state: 'scheduled', publish_at: SAT18, source: { timedBy: 'ann' } }); expect(out()).toBe(0);
        broken = () => false; undone(); await clock();
        expect(mine().state).toBe('draft'); expect(out()).toBe(0);
      });
      it.each(['paused', 'invited', 'inactive', null, 'something new'])('%s and in the academy did not leave: as before, and nobody is sent or told', async (status) => {
        await timed(); flag(on); who(T1).status = status; await clock();
        // Off: published at its hour. On: a draft that lost its hour. Never "was not in the academy".
        expect([mine().state, out()]).toEqual(on ? ['draft', 0] : ['published', 1]);
        expect(mine().source.left).toBeUndefined();
        expect([notes(), h.watch, (db.tables.plan_push_status ?? []).filter((r) => r.athlete_id === T1)]).toEqual([[], [], []]);
      });
      it('whether they left was not read: it keeps its hour', async () => {
        await timed(); flag(on); who(T1).status = 'removed';
        broken = (q) => q.table === 'athletes' && !q.filters.some((f) => f.includes('status'));
        expect(await clock()).toEqual(['planPublishDeferred']);
        expect(mine()).toMatchObject({ state: 'scheduled', publish_at: SAT18 });
      });
      it('a trainee who is there: it goes', async () => {
        await timed(); flag(on); await clock();
        expect(mine().state).toBe('published'); expect(out()).toBe(1);
      });
    });
    it('the switch off: an under-21 who is not in the academy, as before', async () => {
      await timed(); flag(false); Object.assign(who(T1), { is_youth: true, is_academy: false });
      await clock(); expect(mine().state).toBe('published');
    });
    it('another coach now, the switch on: a draft, and not "was not in the academy"', async () => {
      await timed(); who(T1).academy_coach_id = 'ben'; await clock();
      expect(mine().source.left).toBeUndefined();
    });
  });
  it('not asked for (the app says that the timing is cancelled), emptied, a day in question, or off: a draft again', async () => {
    const timed = async () => { await S.saveDraft(db.client, W, plan(), 'club'); await publish({ mode: 'scheduled' }); expect(row().state).toBe('scheduled'); };
    await timed(); await put({ body: plan('אחר') }); expect(row()).toMatchObject({ state: 'draft', publish_at: null });
    // An older app saves over the timing: the card says so, until it is timed again.
    at(FRI12); expect((await card()).club).toEqual({ state: 'draft', at: null, lost: true });
    await put({ body: plan('שוב') }); expect((await card()).club).toMatchObject({ state: 'draft', lost: true });
    await publish({ mode: 'scheduled' }); expect((await card()).club).toEqual({ state: 'timed', at: SAT18 });
    at('2026-12-31T12:00:00Z');
    await timed(); await put({ body: { workouts: [] }, keepTiming: true }); expect(row()).toMatchObject({ state: 'draft', publish_at: null });
    await timed(); await put({ body: plan('x', 9), keepTiming: true }); expect(row().state).toBe('draft');
    await put({ body: { workouts: [] } }); await timed(); flag(false); await put({ body: plan('אחר'), keepTiming: true }); expect(row()).toMatchObject({ state: 'draft', publish_at: null });
  });
});
