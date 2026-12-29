import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * TWO COACHES, ONE DRAFT. Publish sends whatever draft stands at that moment, so Dana's save
 * between Avi's look and Avi's tap went to the whole club unseen. With `draftVersion` the publish
 * is of the draft Avi saw, or a 409 and nothing at all; without it, exactly as before.
 */

const pushed: Array<{ who: string; name: string }> = [];
const told: string[] = [];
let me = 'avi';
let db: ReturnType<typeof createMemoryDb>;

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { athlete: { id: string }; plannedWorkouts: Array<{ name: string }> }) => { pushed.push({ who: o.athlete.id, name: o.plannedWorkouts[0].name }); return { status: 'success' }; } }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => ({}), notifyAthletes: async (l: Array<{ athleteId: string }>) => { told.push(...l.map((x) => x.athleteId)); } }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => undefined }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => undefined }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {}, ParseTimeoutError: class extends Error {} }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: { athleteId: me, isStaff: true, role: 'coach', roles: ['coach'] } }) }));

const week = await import('@/app/api/plan-builder/weeks/[week]/route');
const publish = await import('@/app/api/plan-builder/weeks/[week]/publish/route');

const W = '2026-12-27';
const params = { params: Promise.resolve({ week: W }) };
const body = (name: string) => ({ workouts: [{ dayOfWeek: 1, name, steps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'open' }] }] });
const call = (method: string, b?: unknown) => new Request(`http://x/api/plan-builder/weeks/${W}`, { method, body: b ? JSON.stringify(b) : undefined }) as never;

const save = async (who: string, name: string) => { me = who; const r = await week.PUT(call('PUT', { body: body(name) }), params); expect(r.status).toBe(200); return (await r.json()).draft; };
const look = async (who: string) => { me = who; return (await (await week.GET(call('GET'), params)).json()).draft; };
const tap = async (who: string, b: Record<string, unknown> = {}) => { me = who; const r = await publish.POST(call('POST', { mode: 'now', ...b }), params); return { status: r.status, body: await r.json() }; };
const rows = () => db.tables.weekly_plan_versions;
const clubPlan = () => db.tables.weekly_plans[0]?.parsed_workouts.workouts[0].name;
const nothingWent = () => { expect(pushed).toEqual([]); expect(told).toEqual([]); expect(db.tables.weekly_plans).toEqual([]); };
/** Runs `act` once, just before the first UPDATE of a version whose payload matches. */
function justBefore(match: (payload: Record<string, unknown>) => boolean, act: () => void) {
  const from = db.client.from.bind(db.client);
  let done = false;
  db.client.from = (t: string) => {
    const q = from(t);
    if (t === 'weekly_plan_versions') {
      const update = q.update.bind(q);
      q.update = (p: Record<string, unknown>) => { if (!done && match(p)) { done = true; act(); } return update(p); };
    }
    return q;
  };
}

// Before the days of the week: a club week is sent from today on.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });
beforeEach(() => {
  pushed.length = 0; told.length = 0;
  db = createMemoryDb({
    schema: {
      weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      plan_edit_locks: ['week_start', 'athlete_id', 'editor_id', 'editor_name', 'heartbeat_at'],
      plan_push_status: ['athlete_id', 'version_id', 'state', 'error_code', 'error', 'attempts', 'retry_at', 'updated_at'],
      athletes: ['id', 'name', 'status', 'garmin_auth', 'has_garmin', 'is_academy', 'group_id', 'notification_prefs'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
    },
  });
  db.tables.athletes.push({ id: 'runner', name: 'R', status: 'active', garmin_auth: {}, is_academy: false, group_id: null });
});

// A save here names no version, so the other coach's draft that it writes over is kept beside the week's versions (timed-beside.ts keepOverwritten).
const isKept = (r: { source?: unknown }) => (r.source as { kind?: string } | null)?.kind === 'replaced_unsent';
const versions = () => rows().filter((r) => !isKept(r));
const keptNames = () => rows().filter(isKept).map((r) => r.body.workouts[0].name);

describe('publish with draftVersion', () => {
  it('publishes the draft the coach looked at', async () => {
    const saved = await save('avi', 'A');
    const seen = await look('avi');
    expect(seen.draftVersion).toBe(saved.draftVersion);
    expect((await tap('avi', { draftVersion: seen.draftVersion })).body).toMatchObject({ published: true });
    expect(pushed).toEqual([{ who: 'runner', name: 'A' }]);
    expect(rows()).toMatchObject([{ state: 'published', published_by: 'avi' }]);
  });

  it("a colleague saved in between: 409 draft_changed, nothing goes out, their draft stands", async () => {
    await save('avi', 'A');
    const seen = await look('avi');
    await save('dana', 'B');
    const r = await tap('avi', { draftVersion: seen.draftVersion });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('draft_changed');
    expect(r.body.error).toMatch(/[א-ת]/);
    nothingWent();
    expect(versions()).toMatchObject([{ state: 'draft', body: { workouts: [{ name: 'B' }] } }]);
    expect(keptNames()).toEqual(['A']);
    expect((await tap('avi', { draftVersion: (await look('avi')).draftVersion })).status).toBe(200);
    expect(clubPlan()).toBe('B');
  });

  it('the save lands after the read, right before the write: still 409 (the write itself checks)', async () => {
    const { draftVersion } = await save('avi', 'A');
    justBefore((p) => p.state === 'published', () => Object.assign(rows()[0], { body: body('B'), source: { rev: 'dana' } }));
    expect((await tap('avi', { draftVersion })).status).toBe(409);
    nothingWent();
    expect(rows()[0].state).toBe('draft');
  });

  it('both coaches tap: one publish, one 409', async () => {
    await save('avi', 'A');
    const { draftVersion } = await look('avi');
    const [a, b] = await Promise.all([tap('avi', { draftVersion }), tap('dana', { draftVersion })]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(pushed).toHaveLength(1);
  });

  it("a colleague's save that lands just after the publish is a new draft, and never un-publishes it", async () => {
    const { draftVersion } = await save('avi', 'A');
    justBefore((p) => 'body' in p, () => Object.assign(rows()[0], { state: 'published' }));
    const next = await save('dana', 'B');
    expect(versions().map((r) => [r.version, r.state, r.body.workouts[0].name])).toEqual([[1, 'published', 'A'], [2, 'draft', 'B']]);
    expect(next.draftVersion).not.toBe(draftVersion);
  });

  it('a new hour without draftVersion, while the clock publishes the week: refused, and it stays published', async () => {
    await save('avi', 'one');
    justBefore((p) => p.state === 'scheduled', () => { rows()[0].state = 'published'; });
    const r = await tap('avi', { mode: 'scheduled', publishAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(r).toMatchObject({ status: 409, body: { code: 'draft_changed' } });
    expect(rows()[0]).toMatchObject({ state: 'published' });
  });

  it('scheduling checks it too, and leaves nothing scheduled', async () => {
    const { draftVersion } = await save('avi', 'A');
    await save('dana', 'B');
    const at = new Date(Date.now() + 3_600_000).toISOString();
    expect((await tap('avi', { mode: 'scheduled', publishAt: at, draftVersion })).status).toBe(409);
    expect(rows()[0]).toMatchObject({ state: 'draft', publish_at: null });
    const now = await look('avi');
    expect((await tap('avi', { mode: 'scheduled', publishAt: at, draftVersion: now.draftVersion })).body).toEqual({ scheduled: true, publishAt: at });
    expect(rows()[0]).toMatchObject({ state: 'scheduled', publish_at: at });
  });

  it('the same content saved again is the same version', async () => {
    const { draftVersion } = await save('avi', 'A');
    await save('dana', 'A');
    expect((await tap('avi', { draftVersion })).status).toBe(200);
  });

  it('a draft saved before this shipped (no rev) has a version, and a save since breaks it', async () => {
    rows().push({ id: uid(), week_start: W, athlete_id: null, version: 1, state: 'draft', body: body('old'), source: null, created_at: 'x' });
    const { draftVersion } = await look('avi');
    justBefore((p) => p.state === 'published', () => Object.assign(rows()[0], { body: body('B'), source: { rev: 'dana' } }));
    expect((await tap('avi', { draftVersion })).status).toBe(409);
    Object.assign(rows()[0], { body: body('old'), source: null });
    expect((await tap('avi', { draftVersion })).status).toBe(200);
  });

  it('the plan write fails: an error, and the draft is a draft again', async () => {
    const { draftVersion } = await save('avi', 'A');
    const from = db.client.from.bind(db.client);
    db.client.from = (t: string) => { if (t === 'weekly_plans') throw new Error('down'); return from(t); };
    expect((await tap('avi', { draftVersion })).status).toBeGreaterThanOrEqual(500);
    expect(rows()[0].state).toBe('draft');
    expect(pushed).toEqual([]);
  });

  it('an update of a published week still tells and compares against the version before it', async () => {
    await tap('avi', { draftVersion: (await save('avi', 'A')).draftVersion });
    pushed.length = 0;
    expect((await tap('avi', { draftVersion: (await save('avi', 'B')).draftVersion })).body.published).toBe(true);
    expect(pushed).toEqual([]); // a change reaches watches only when asked (DEFAULT_OVERWRITE_WATCH)
    expect(rows().map((r) => r.state)).toEqual(['superseded', 'published']);
  });
});

describe('publish with publishedId: the week that was out when the page was read', () => {
  const beside = (name: string, version: number): string => {
    const id = uid();
    rows().push({ id, week_start: W, athlete_id: null, plan_id: null, version, state: 'published', body: body(name), source: null, published_at: '2026-12-24T10:00:00Z' });
    return id;
  };
  it('a newer week is out beside the same draft: 409, nothing goes out and nothing changes', async () => {
    beside('old', 1);
    const mine = await save('avi', 'Mine');
    rows().find((r) => r.state === 'published')!.state = 'superseded';
    const newer = beside('Newer', 3);
    const before = JSON.stringify(rows());
    for (const mode of ['now', 'scheduled']) {
      for (const publishedId of ['none', 'another']) expect(await tap('avi', { mode, draftVersion: mine.draftVersion, publishedId })).toMatchObject({ status: 409, body: { code: 'draft_changed' } });
    }
    nothingWent();
    expect(JSON.stringify(rows())).toBe(before);
    expect((await tap('avi', { draftVersion: mine.draftVersion, publishedId: newer })).status).toBe(200); // seen by now
  });
  it('the week it read was taken down since: that is not a newer one', async () => {
    const mine = await save('avi', 'Mine');
    expect((await tap('avi', { draftVersion: mine.draftVersion, publishedId: 'gone' })).status).toBe(200);
  });
  it.each([[{}], [{ publishedId: null }], [{ publishedId: '' }]])('not sent (%j): as before', async (more: Record<string, unknown>) => {
    const mine = await save('avi', 'Mine');
    beside('Newer', 3);
    expect((await tap('avi', { draftVersion: mine.draftVersion, ...more })).status).toBe(200);
  });
});

describe('without draftVersion (released apps, the web)', () => {
  it('publishes whatever draft stands, as before', async () => {
    await save('avi', 'A');
    await save('dana', 'B');
    expect((await tap('avi')).status).toBe(200);
    expect(clubPlan()).toBe('B');
    expect((await tap('avi', { draftVersion: null })).body).toEqual({ error: 'no draft to publish' });
  });
});

describe('scheduled for an hour that is over (26.12)', () => {
  const PASSED = '2026-12-25T09:00:00.000Z';
  const refused = (publishAt?: string) => ({ status: 409, body: { code: 'schedule_passed', error: expect.stringMatching(/[א-ת]/), ...(publishAt ? { publishAt } : {}) } });
  it('"not now": refused, and nothing goes out or changes, with a picked hour and with the usual one', async () => {
    await save('avi', 'A');
    const seen = await look('avi');
    const before = structuredClone(rows());
    expect(await tap('avi', { mode: 'scheduled', now: false, publishAt: PASSED, draftVersion: seen.draftVersion })).toEqual(refused(PASSED));
    const usual = (await tap('avi', { mode: 'scheduled', now: false })).body.publishAt as string; // still ahead: it is timed
    expect(Date.parse(usual)).toBeGreaterThan(Date.now());
    db.tables.weekly_plan_versions.splice(0, 1, ...before);
    vi.setSystemTime(Date.parse(usual) + 1000);
    expect(await tap('avi', { mode: 'scheduled', now: false })).toEqual(refused(usual));
    expect(rows()).toEqual(before);
    nothingWent();
  });
  it.each([['no field (app 46.25)', {}], ['"now"', { now: true }]])('%s: published at once, as before', async (_n, more) => {
    await save('avi', 'A');
    expect(await tap('avi', { mode: 'scheduled', publishAt: PASSED, ...more })).toMatchObject({ status: 200, body: { published: true } });
    expect(pushed).toEqual([{ who: 'runner', name: 'A' }]);
  });
  it('not a time: refused with no field too, and "now" publishes', async () => {
    await save('avi', 'A');
    expect(await tap('avi', { mode: 'scheduled', publishAt: 'evening' })).toEqual(refused());
    nothingWent();
    expect((await tap('avi', { mode: 'scheduled', publishAt: 'evening', now: true })).body).toMatchObject({ published: true });
  });
  it('an hour still ahead is kept, with "now" too', async () => {
    await save('avi', 'A');
    const at = '2026-12-25T10:00:30.000Z';
    for (const more of [{}, { now: false }, { now: true }]) expect(await tap('avi', { mode: 'scheduled', publishAt: at, ...more })).toEqual({ status: 200, body: { scheduled: true, publishAt: at } });
    nothingWent();
  });
});
