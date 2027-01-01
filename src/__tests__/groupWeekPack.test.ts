// One pack with a week of its own (switch group_weeks): only that pack is written, sent and told, and the club's next publish leaves it alone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

const sent: Array<{ who: string; week: Array<{ name: string; pace?: number; groupPaces?: unknown }> }> = [];
const notes: Array<{ athleteId: string; kind: string }> = [];
let db: ReturnType<typeof createMemoryDb>;
let caller: Record<string, unknown>;

/* eslint-disable @typescript-eslint/no-explicit-any */
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: any) => {
  sent.push({ who: o.athlete.id, week: o.plannedWorkouts.map((x: any) => ({ name: x.name, pace: x.steps[0].targetPaceMinPerKm, groupPaces: x.steps[0].groupPaces })) });
  return { status: 'success' };
} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => ({}), notifyAthletes: async (l: any[]) => { notes.push(...l); return l.map(() => ({ status: 'fulfilled', value: { ok: true } })); } }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => undefined }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => undefined }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller }) }));

const S = await import('@/lib/plan-builder/server');
const R = await import('@/app/api/plan-builder/group-week/route');
const { splitIntoGroups } = await import('@/lib/ai/splitGroups');
const { diffPlans, affectedGroups } = await import('@/lib/plan-builder/diff');
const { unifyPacks } = await import('@/lib/plan-builder/from-packs');
const { sentGroupWeek } = await import('@/lib/plans/sent-version');
const { clearYouthCache } = await import('@/lib/youth/world');

const W = '2026-12-27', URL_ = 'http://x.test/api/plan-builder/group-week';
const lanes = (p: number, notes?: string) => ({ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'pace', targetPaceMinPerKm: p, targetPaceMaxPerKm: p, group2Pace: { min: p + 10, max: p + 10 }, group3Pace: { min: p + 20, max: p + 20 }, ...(notes ? { notes } : {}) });
const day = (dayOfWeek: number, name: string, step: object) => ({ dayOfWeek, name, steps: [step] });
const CLUB = { workouts: [day(0, 'ראשון', lanes(255, '4:15 (4:25) ((4:35))')), day(2, 'שלישי', lanes(200)), day(4, 'חמישי', lanes(300))] } as any;
const one = (p: number) => ({ order: 1, type: 'active', durationType: 'time', durationValue: 1200, targetType: 'pace', targetPaceMinPerKm: p, targetPaceMaxPerKm: p, notes: `${Math.floor(p / 60)}:${String(p % 60).padStart(2, '0')}` });
const OWN = [day(1, 'של שלוש', one(290)), day(4, 'חמישי אחר', one(310))] as any[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-27T00:30:00Z') });
  clearYouthCache(); sent.length = 0; notes.length = 0;
  caller = { athleteId: 'coach', isStaff: true, isSuperUser: false, role: 'coach', roles: ['coach'] };
  db = createMemoryDb({ schema: {
    weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
    weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
    plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at'],
    plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
    plan_parse_jobs: ['id', 'week_start', 'input_kind', 'created_by', 'status', 'stage', 'started_at', 'finished_at', 'error', 'error_code', 'result', 'created_at'],
    athletes: ['id', 'name', 'status', 'garmin_auth', 'has_garmin', 'is_academy', 'group_id', 'notification_prefs', 'is_test_account', 'is_youth', 'coach_id', 'academy_coach_id', 'role', 'extra_roles'],
    groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_at', 'set_by', 'note'], activity_plan_matches: ['id', 'weekly_plan_id', 'athlete_id', 'workout_key'], academy_bands: ['id', 'band_number', 'name', 'active'], academy_trainee_coaches: ['athlete_id', 'coach_id'], workout_deliveries: ['id', 'plan_id', 'athlete_id', 'status', 'workout_key', 'device_confirmed_at'],
  } });
  db.tables.feature_enablements.push({ feature: 'group_weeks', scope_type: 'club', scope_id: '*', enabled: true });
  db.tables.athletes.push({ id: 'coach', name: 'coach', status: 'inactive', role: 'coach', is_academy: false, group_id: null, coach_id: COACH_ID });
  ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].forEach((marathonGoal, i) => {
    db.tables.groups.push({ id: `g${i + 1}`, coach_id: COACH_ID, name: `קבוצה ${i + 1}`, pace_profile: { marathonGoal }, created_at: `2026-01-0${i + 1}` });
    db.tables.athletes.push({ id: `p${i + 1}`, name: `p${i + 1}`, status: 'active', garmin_auth: {}, has_garmin: true, is_academy: false, group_id: `g${i + 1}`, coach_id: COACH_ID });
  });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const club = async (body: any = CLUB, o: object = {}) => S.publishVersion(db.client, await S.saveDraft(db.client, W, body, 'coach'), S.defaultOpts({ overwriteWatch: true, ...o }), 'coach');
const row = () => db.tables.weekly_plans.find((p) => !p.athlete_id)!;
const names = (n: 1 | 2 | 3, at: any = row().parsed_workouts) => splitIntoGroups(unifyPacks(at) as any)[`group${n}`].workouts.map((x) => x.name);
const ask = async (r: Promise<Response>) => { const x = await r; return { status: x.status, ...(await x.json()) } as any; };
const get = (to = '&to=pack:3') => ask(R.GET(new Request(`${URL_}?week=${W}${to}`)));
const send = (method: 'PUT' | 'POST', b: object) => ask(R[method](new Request(URL_, { method, body: JSON.stringify({ week: W, to: 'pack:3', ...b }) })));
const own = async (o: object = {}, workouts = OWN) => { const d = await send('PUT', { rev: null, workouts }); return send('POST', { rev: d.rev, send: true, notify: true, ...o }); };
const quiet = () => { sent.length = 0; notes.length = 0; };

it('off: every door answers feature_off', async () => {
  db.tables.feature_enablements.length = 0;
  expect([await get(''), await get(), await send('PUT', { rev: null, workouts: OWN }), await send('POST', { rev: 1, send: true, notify: true }), await ask(R.DELETE(new Request(`${URL_}?week=${W}&to=pack:3&rev=1`)))].map((r) => [r.status, r.code])).toEqual(Array(5).fill([404, 'feature_off']));
  expect(db.tables.plan_parse_jobs).toEqual([]);
});

it('the club\'s week has to be out first, and nothing is written', async () => {
  expect(await own()).toMatchObject({ status: 409, code: 'no_club_week' });
  expect([db.tables.weekly_plan_versions, db.tables.weekly_plans, sent, notes]).toEqual([[], [], [], []]);
});

describe('pack 3 gets a week of its own', () => {
  beforeEach(async () => { await club(); quiet(); });

  it('starts from what the pack has now, and says who gets it', async () => {
    const s = await get();
    expect(s).toMatchObject({ rev: null, from: 'now', runners: 1, watches: 1, own: false, clubWeek: true });
    expect(s.workouts.map((x: any) => [x.name, x.steps[0].targetPaceMinPerKm])).toEqual([['ראשון', 275], ['שלישי', 220], ['חמישי', 320]]);
  });

  it('a save reaches nobody', async () => {
    const before = JSON.stringify([db.tables.weekly_plans, db.tables.weekly_plan_versions]);
    expect(await send('PUT', { rev: null, workouts: OWN })).toMatchObject({ status: 200, rev: 1, from: 'draft' });
    expect(await send('PUT', { rev: null, workouts: OWN })).toMatchObject({ status: 409, code: 'rev_changed', state: { rev: 1 } });
    expect([JSON.stringify([db.tables.weekly_plans, db.tables.weekly_plan_versions]) === before, sent, notes]).toEqual([true, [], []]);
    expect(await S.listParseJobs(db.client, W, 'coach')).toEqual([]);
  });

  it('only that pack is written, sent and told, with its own paces', async () => {
    expect(await own()).toMatchObject({ status: 200, own: true, from: 'now', rev: null, published: { scope: [3], pushed: 1 } });
    expect([names(1), names(2), names(3)]).toEqual([['ראשון', 'שלישי', 'חמישי'], ['ראשון', 'שלישי', 'חמישי'], ['של שלוש', 'חמישי אחר']]);
    expect(row().parsed_workouts.group3.workouts.map((x: any) => x.steps[0].targetPaceMinPerKm)).toEqual([290, 310]);
    expect(sent).toEqual([{ who: 'p3', week: [{ name: 'של שלוש', pace: 290, groupPaces: undefined }, { name: 'חמישי אחר', pace: 310, groupPaces: undefined }] }]);
    expect(notes.map((x) => [x.athleteId, x.kind])).toEqual([['p3', 'plan_changed']]);
    expect((await sentGroupWeek(db.client, W))!.group3.workouts.map((x) => x.name)).toEqual(['של שלוש', 'חמישי אחר']);
  });

  it('the builder still opens the club\'s week, and its next publish leaves the pack alone', async () => {
    await own(); quiet();
    const s: any = await S.weekState(db.client, W, 'coach');
    expect([s.published.body.workouts.map((x: any) => x.name), s.ownPacks]).toEqual([['ראשון', 'שלישי', 'חמישי'], [3]]);
    // An app that knows nothing of it saves what it was shown.
    await club({ workouts: [...CLUB.workouts.slice(0, 2), day(4, 'חמישי חדש', lanes(290))] });
    expect(sent.map((x) => x.who).sort()).toEqual(['p1', 'p2']);
    expect(notes.map((x) => x.athleteId).sort()).toEqual(['p1', 'p2']);
    expect([names(1), names(3)]).toEqual([['ראשון', 'שלישי', 'חמישי חדש'], ['של שלוש', 'חמישי אחר']]);
    expect(sent[0].week[0].groupPaces).toBeTruthy();
  });

  it('and back to the club\'s week', async () => {
    await own(); quiet();
    expect(await ask(R.DELETE(new Request(`${URL_}?week=${W}&to=pack:3&own=1&send=1&notify=0`, { method: 'DELETE' })))).toMatchObject({ status: 200, own: false, published: { scope: [3] } });
    expect([sent.map((x) => x.who), notes]).toEqual([['p3'], []]);
    expect(row().parsed_workouts.builder).toBeUndefined();
    expect(row().parsed_workouts.workouts.map((x: any) => x.name)).toEqual(['ראשון', 'שלישי', 'חמישי']);
    expect(await ask(R.DELETE(new Request(`${URL_}?week=${W}&to=pack:3&own=1&send=1&notify=0`, { method: 'DELETE' })))).toMatchObject({ status: 409, code: 'no_change' });
  });

  it('a draft of the club\'s week that stands is not published with it, and stays', async () => {
    await S.saveDraft(db.client, W, { workouts: [day(0, 'טיוטה', lanes(250))] } as any, 'coach');
    await own();
    expect(names(1)).toEqual(['ראשון', 'שלישי', 'חמישי']);
    expect((await S.draftFor(db.client, W))!.body.workouts.map((x) => x.name)).toEqual(['טיוטה']);
  });

  it('without the watches nobody\'s waiting send is dropped', async () => {
    const at = db.tables.weekly_plan_versions[0].id;
    Object.assign(db.tables.plan_push_status.find((x) => x.athlete_id === 'p1')!, { state: 'backoff', retry_at: '2026-12-27T03:00:00Z' });
    await own({ send: false });
    const line = db.tables.plan_push_status.filter((x) => x.athlete_id === 'p1' && x.version_id !== at);
    expect(line.map((x) => x.state)).toEqual(['backoff']);
    expect(sent).toEqual([]);
  });

  it('the days that passed stay what they had', async () => {
    vi.setSystemTime(new Date('2026-12-29T10:00:00Z'));
    await own();
    expect(names(3)).toEqual(['ראשון', 'חמישי אחר']);
  });

  it('somebody else edits the club\'s week: nothing goes out', async () => {
    db.tables.plan_edit_locks.push({ week_start: W, athlete_id: null, editor_id: 'else', editor_name: 'x', heartbeat_at: new Date().toISOString() });
    expect(await own()).toMatchObject({ status: 409, code: 'being_edited' });
    expect(names(3)).toEqual(['ראשון', 'שלישי', 'חמישי']);
  });

  it('a publish that fails leaves no draft of the club\'s week behind', async () => {
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => { const q: any = from(t); if (t === 'weekly_plans') q.update = () => { throw new Error('down'); }; return q; }) as never;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await own()).status).toBe(503);
    db.client.from = from as never;
    expect([await S.draftFor(db.client, W), names(3), sent]).toEqual([null, ['ראשון', 'שלישי', 'חמישי'], []]);
  });
});

it('a change of the club\'s week is none of a pack with its own', () => {
  const from = { workouts: CLUB.workouts, packWeeks: { 3: { workouts: OWN } } } as any;
  const to = { workouts: CLUB.workouts.slice(0, 2) } as any;
  expect(affectedGroups(diffPlans(from, to))).toEqual([1, 2]);
  expect(diffPlans(from, from)).toEqual([]);
  expect(affectedGroups(diffPlans(from, { ...from, packWeeks: {} }))).toEqual([3]);
});

it('a row whose lists somebody changed since is not read as the builder\'s', async () => {
  await club(); await own();
  const at = structuredClone(row().parsed_workouts);
  at.group1.workouts.pop();
  expect(unifyPacks(at)).toBe('differ');
});
