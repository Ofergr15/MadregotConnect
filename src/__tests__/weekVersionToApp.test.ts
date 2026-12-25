import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * What the app is told about a trainee's week it is about to publish (R120-01): `weekVersion`. With it the app knows that
 * a day changed elsewhere stays, reads the week as it went out, and sends THAT to the watch. Without it a quiet publish
 * put the draft's old day on the watch while the plan held the new one. The screen here does what the app does: it reads
 * the week, hands `weekVersion` back with every save, reads again before it publishes and once more after.
 */

vi.useFakeTimers({ toFake: ['Date'] });
vi.setSystemTime(new Date('2026-10-11T06:00:00+03:00'));
afterAll(() => { vi.useRealTimers(); });
const WEEK = '2026-10-18';

const sends = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { plannedWorkouts: ParsedWorkout[] }) => { sends.push(...o.plannedWorkouts.map((w) => w.name)); return { status: 'success' }; } }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: true }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<object>()),
  requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: 'me', isSuperUser: true }, pair: { isAcademy: true } }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'me', isSuperUser: true } }) }));
let db: ReturnType<typeof createMemoryDb>;
/** The leases of cron_locks (migration 355), as its two functions keep them. */
let leases: Map<string, string>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));

const week = await import('@/app/api/plan-builder/weeks/[week]/route');
const publishRoute = await import('@/app/api/plan-builder/weeks/[week]/publish/route');
const { writeIndividualWeek } = await import('@/lib/plan-builder/server');
const { storedWeekVersion } = await import('@/lib/plans/week-guard');

const A = uid();
const run = (dayOfWeek: number, name: string): ParsedWorkout => ({
  dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }],
} as ParsedWorkout);
const stored = () => db.tables.weekly_plans.filter((r) => r.athlete_id === A && r.week_start_date === WEEK);
const names = () => ((stored()[0]?.parsed_workouts.workouts ?? []) as ParsedWorkout[]).map((w) => `${w.dayOfWeek} ${w.name}`).sort();
const row = (id: string) => db.tables.weekly_plan_versions.find((v) => v.id === id)!;
/** Another coach's save, through the academy's writer. */
const theirs = (workouts: ParsedWorkout[]) =>
  writeIndividualWeek(db.client as never, { athleteId: A, weekStart: WEEK, parsed: { workouts } as never, status: 'pushed' });
const req = (method: string, body: object) => new Request(`http://x/w?athleteId=${A}`, { method, body: JSON.stringify(body) }) as never;
const params = { params: Promise.resolve({ week: WEEK }) };
type Week = { weekVersion?: string; pastDaysStay?: boolean; published: { body: { workouts: ParsedWorkout[] } } | null; draft: { id: string | null; draftVersion?: string } | null };
const open = async () => {
  const r = await week.GET(new Request(`http://x/w?athleteId=${A}`) as never, params);
  expect(r.status).toBe(200);
  return await r.json() as Week;
};
/** A save, with the version the screen holds (undefined = an app that knows none). */
const save = async (weekVersion: unknown, ...workouts: ParsedWorkout[]) => {
  const r = await week.PUT(req('PUT', { body: { workouts }, ...(weekVersion === undefined ? {} : { weekVersion }) }), params);
  expect(r.status).toBe(200);
  return await r.json() as { draft: { id: string; draftVersion: string }; weekVersion?: string };
};
const publish = async (draftVersion: string, over: object = {}) => {
  const r = await publishRoute.POST(req('POST', { mode: 'now', overwriteWatch: true, draftVersion, ...over }), params);
  return { status: r.status, body: await r.json() as { code?: string; days?: number[]; weekVersion?: string } };
};
const said = (w: Week) => (w.published?.body.workouts ?? []).map((x) => `${x.dayOfWeek} ${x.name}`).sort();
const outNow = () => storedWeekVersion(stored()[0]?.parsed_workouts);

beforeEach(async () => {
  leases = new Map();
  db = createMemoryDb({ schema: SCHEMA, unique: { weekly_plan_versions: [['week_start', 'athlete_id', 'version']] }, defaults: { weekly_plans: () => ({ id: uid(), created_at: '2026-10-01T00:00:00Z' }), weekly_plan_versions: () => ({ id: uid() }) } });
  (db.client as unknown as { rpc: unknown }).rpc = async (fn: string, a: { p_name: string; p_holder: string }) => {
    if (fn === 'cron_lock_release') { if (leases.get(a.p_name) === a.p_holder) leases.delete(a.p_name); return { data: true, error: null }; }
    if (leases.has(a.p_name)) return { data: false, error: null };
    leases.set(a.p_name, a.p_holder);
    return { data: true, error: null };
  };
  db.tables.athletes.push({ id: A, coach_id: COACH_ID, name: 'Ann', group_id: null, status: 'active', approved: true, is_academy: true, garmin_auth: { t: 1 } });
  await theirs([run(0, 'sun'), run(2, 'tue')]);
  sends.length = 0;
});

describe.each([
  ['the server sends to the watch', { push: true }],
  ['a quiet publish, where the app sends to the watch itself', { push: false, notify: false }],
])('another coach changes Tuesday while a draft of the week is open: %s', (_n, how) => {
  it('the new Tuesday is in the plan, in the answer and in what is sent', async () => {
    const first = await open();
    await save(first.weekVersion, run(0, 'mine'), run(2, 'tue'));
    await theirs([run(0, 'sun'), run(2, 'tue, theirs')]);
    // The app reads again before it publishes, and saves with what that says: the draft still has the old Tuesday.
    const again = await open();
    expect(again.weekVersion).toBe(first.weekVersion);
    const { draft } = await save(again.weekVersion, run(0, 'mine'), run(2, 'tue'));
    const r = await publish(draft.draftVersion, how);
    expect(r.status).toBe(200);
    expect(names()).toEqual(['0 mine', '2 tue, theirs']);
    // With a version the app sends `published.body` of the week it reads now, not its own page.
    const after = await open();
    expect(after.weekVersion).toBeTypeOf('string');
    expect(said(after)).toEqual(['0 mine', '2 tue, theirs']);
    expect(after.weekVersion).toBe(outNow());
    expect(r.body.weekVersion).toBe(outNow());
    expect(sends).toEqual(how.push ? ['mine', 'tue, theirs'] : []);
  });
});

it('Tuesday changed between opening the week and the first save: the screen says what it saw, and it stays', async () => {
  const { weekVersion } = await open();
  await theirs([run(0, 'sun'), run(2, 'tue, theirs')]);
  const { draft } = await save(weekVersion, run(0, 'mine'), run(2, 'tue'));
  expect((await publish(draft.draftVersion)).status).toBe(200);
  expect(names()).toEqual(['0 mine', '2 tue, theirs']);
});

it('a save cannot move the week a draft was begun on: named by the week that is out now, its old Tuesday would replace the new one', async () => {
  const { weekVersion } = await open();
  const s = await save(weekVersion, run(0, 'mine'), run(2, 'tue'));
  expect(s.weekVersion).toBe(weekVersion);
  await theirs([run(0, 'sun'), run(2, 'tue, theirs')]);
  const later = await save(outNow(), run(0, 'mine'), run(2, 'tue'));
  expect(later.weekVersion).toBe(weekVersion);
  await publish(later.draft.draftVersion);
  expect(names()).toEqual(['0 mine', '2 tue, theirs']);
});

it('a day both changed: refused; the week then names what its coach was told, and the next publish goes', async () => {
  const { draft } = await save((await open()).weekVersion, run(0, 'sun'), run(2, 'mine'));
  await theirs([run(0, 'sun'), run(2, 'theirs')]);
  expect(await publish(draft.draftVersion)).toMatchObject({ status: 422, body: { code: 'week_changed', days: [2] } });
  const told = await open();
  const again = await save(told.weekVersion, run(0, 'sun'), run(2, 'mine'));
  expect((await publish(again.draft.draftVersion)).status).toBe(200);
  expect(names()).toEqual(['0 sun', '2 mine']);
});

it('a draft from before this was kept goes out whole, so nothing is promised: no version, in the week and in the save', async () => {
  const { draft } = await save((await open()).weekVersion, run(0, 'mine'), run(2, 'tue'));
  row(draft.id).source = {};
  expect(await open()).not.toHaveProperty('weekVersion');
  expect(await save(outNow(), run(0, 'mine'), run(2, 'tue'))).not.toHaveProperty('weekVersion');
  await theirs([run(0, 'sun'), run(2, 'tue, theirs')]);
  const now = (await open()).draft!;
  expect((await publish(now.draftVersion!)).status).toBe(200);
  expect(names()).toEqual(['0 mine', '2 tue']);
});

it.each([[undefined], [7], [null], ['garbage'], ['2:ab,'], ['9:ab'], ['2']])('a save that names no version (%s): begun on the week that is out, as before', async (sent) => {
  const s = await save(sent, run(0, 'mine'), run(2, 'tue'));
  expect(s.weekVersion).toBe(outNow());
  expect(row(s.draft.id).source.seen).toBe(outNow());
});

it('a workout the coach took out stays out, whatever the save named', async () => {
  for (const sent of ['garbage', (await open()).weekVersion]) {
    const { draft } = await save(sent, run(0, 'sun'));
    expect((await publish(draft.draftVersion)).status).toBe(200);
    expect(names()).toEqual(['0 sun']);
    await theirs([run(0, 'sun'), run(2, 'tue')]);
  }
});

it('two workouts on one day: the version the week gives is one the save takes', async () => {
  await theirs([run(0, 'sun'), run(2, 'morning'), run(2, 'evening')]);
  const { weekVersion } = await open();
  expect(weekVersion).toContain('+');
  await theirs([run(0, 'sun, theirs'), run(2, 'morning'), run(2, 'evening')]);
  expect((await save(weekVersion, run(0, 'sun'))).weekVersion).toBe(weekVersion);
});

it('a week with nothing in it yet has a version too: the empty one', async () => {
  db.tables.weekly_plans.length = 0; db.tables.weekly_plan_versions.length = 0;
  const w = await open();
  expect(w.weekVersion).toBe('');
  const { draft } = await save(w.weekVersion, run(0, 'mine'));
  await theirs([run(0, 'theirs')]);
  expect(await publish(draft.draftVersion)).toMatchObject({ status: 422, body: { days: [0] } });
});

it("the club's week promises nothing: no version in the week, the save or the publish", async () => {
  const club = (method: string, body?: object) => new Request('http://x/w', { method, ...(body ? { body: JSON.stringify(body) } : {}) }) as never;
  const s = await (await week.PUT(club('PUT', { body: { workouts: [run(1, 'club')] }, weekVersion: 'x' }), params)).json();
  expect(s.draft.id).toBeTruthy();
  expect(s).not.toHaveProperty('weekVersion');
  expect(row(s.draft.id).source).not.toHaveProperty('seen');
  expect(await (await week.GET(club('GET'), params)).json()).not.toHaveProperty('weekVersion');
  const r = await publishRoute.POST(club('POST', { mode: 'now', push: false, notify: false, draftVersion: s.draft.draftVersion }), params);
  expect(r.status).toBe(200);
  expect(await r.json()).not.toHaveProperty('weekVersion');
});
