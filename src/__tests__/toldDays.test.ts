import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * After a stopped publish the page may be closed, and the next publish replaces the other coach's day: the week says so
 * (`toldDays`), and says what the plan holds when no version does (`daysNow`). And a save from a page older than the
 * draft it lands on does not put an old day over a newer one without a word. Real routes over one in-memory database.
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
  requireTraineeAccess: async () => ({ denied: null, caller: { athleteId: who.me, isSuperUser: true }, pair: { isAcademy: true } }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: { athleteId: 'me', isSuperUser: true } }) }));
const who = vi.hoisted(() => ({ me: 'me' }));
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
/** `quiet`: one that sends nothing to a watch, and so leaves no version. */
const theirs = (workouts: ParsedWorkout[], quiet = false) =>
  writeIndividualWeek(db.client as never, { athleteId: A, weekStart: WEEK, parsed: { workouts } as never, status: 'pushed', ...(quiet ? { setStatusOnUpdate: false } : {}) });
const req = (method: string, body: object) => new Request(`http://x/w?athleteId=${A}`, { method, body: JSON.stringify(body) }) as never;
const params = { params: Promise.resolve({ week: WEEK }) };
type Week = { weekVersion?: string; weekVersionNow?: string; pastDaysStay?: boolean; daysNow?: { dayOfWeek: number; workouts: ParsedWorkout[] }[]; toldDays?: number[]; published: { body: { workouts: ParsedWorkout[] } } | null; draft: { id: string | null; draftVersion?: string } | null };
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
/** A save that may be stopped. */
const tries = async (weekVersion: string | undefined, ...workouts: ParsedWorkout[]) => {
  const r = await week.PUT(req('PUT', { body: { workouts }, ...(weekVersion === undefined ? {} : { weekVersion }) }), params);
  return { status: r.status, body: await r.json() as { error?: string; code?: string; days?: number[]; weekVersion?: string; draft?: { draftVersion: string } } };
};
const drafted = () => (db.tables.weekly_plan_versions.find((v) => v.state === 'draft')?.body.workouts as ParsedWorkout[]).map((w) => `${w.dayOfWeek} ${w.name}`).sort();
const said = (w: Week) => (w.published?.body.workouts ?? []).map((x) => `${x.dayOfWeek} ${x.name}`).sort();
const outNow = () => storedWeekVersion(stored()[0]?.parsed_workouts);

beforeEach(async () => {
  who.me = 'me';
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

describe('what the week says beside its versions', () => {
  it('nothing to say: neither field is there', async () => {
    const w = await open();
    expect(w).not.toHaveProperty('daysNow');
    expect(w).not.toHaveProperty('weekVersionNow');
    expect(w).not.toHaveProperty('toldDays');
  });

  it('a day changed, added or emptied without a send: what the plan holds, day by day', async () => {
    await theirs([run(0, 'sun'), run(2, 'tue, theirs'), run(4, 'thu')], true);
    const w = await open();
    expect(said(w)).toEqual(['0 sun', '2 tue']);
    expect(w.daysNow).toMatchObject([{ dayOfWeek: 2, workouts: [{ name: 'tue, theirs' }] }, { dayOfWeek: 4, workouts: [{ name: 'thu' }] }]);
    await theirs([run(0, 'sun')], true);
    expect((await open()).daysNow).toEqual([{ dayOfWeek: 2, workouts: [] }]);
  });

  it('a change that has its version is in `published` already, and a publish on its way says nothing', async () => {
    await theirs([run(0, 'sun'), run(2, 'tue, theirs')]);
    expect(await open()).not.toHaveProperty('daysNow');
    await theirs([run(0, 'sun'), run(2, 'again')], true);
    db.tables.weekly_plan_versions.find((v) => v.state === 'published')!.published_at = null;
    expect(await open()).not.toHaveProperty('daysNow');
  });

  it('a stopped publish, the page closed, opened again: the day it named, until it is published', async () => {
    const { draft } = await save((await open()).weekVersion, run(0, 'mine'), run(2, 'mine'));
    await theirs([run(0, 'sun'), run(2, 'theirs')], true);
    expect(await open()).not.toHaveProperty('toldDays');
    expect(await publish(draft.draftVersion)).toMatchObject({ status: 422, body: { days: [2] } });
    const again = await open();
    expect(again).toMatchObject({ toldDays: [2], daysNow: [{ dayOfWeek: 2, workouts: [{ name: 'theirs' }] }] });
    const s = await save(again.weekVersion, run(0, 'mine too'), run(2, 'mine'));
    expect((await open()).toldDays).toEqual([2]);
    expect((await publish(s.draft.draftVersion)).status).toBe(200);
    expect(await open()).not.toHaveProperty('toldDays');
    await save((await open()).weekVersion, run(0, 'next'), run(2, 'next'));
    expect(await open()).not.toHaveProperty('toldDays');
  });

  it('the coach takes the other day after all: nothing is replaced, nothing is said', async () => {
    const { draft } = await save((await open()).weekVersion, run(0, 'mine'), run(2, 'mine'));
    await theirs([run(0, 'sun'), run(2, 'theirs')]);
    await publish(draft.draftVersion);
    await save((await open()).weekVersion, run(0, 'mine'), run(2, 'theirs'));
    expect(await open()).not.toHaveProperty('toldDays');
  });

  it("the club's week has neither", async () => {
    const r = await week.GET(new Request('http://x/w') as never, params);
    const w = await r.json();
    expect(r.status).toBe(200);
    expect(w).not.toHaveProperty('daysNow');
    expect(w).not.toHaveProperty('toldDays');
  });
});

describe('a save from a page older than the draft it lands on', () => {
  /** A page opened, then Tuesday changed, then a draft begun on the changed week. Gives what the old page holds. */
  const olderPage = async () => {
    const old = (await open()).weekVersion!;
    await theirs([run(0, 'sun'), run(2, 'tue, theirs')]);
    await save((await open()).weekVersion, run(0, 'newer page'), run(2, 'tue, theirs'));
    return old;
  };

  it.each([['the old day, not touched there', 'tue'], ['a day of its own', 'mine']])('%s: stopped, named, nothing saved', async (_n, tue) => {
    const old = await olderPage();
    const version = (await open()).draft!.draftVersion;
    const r = await tries(old, run(0, 'mine'), run(2, tue));
    expect(r).toMatchObject({ status: 422, body: { code: 'week_changed', days: [2], weekVersion: outNow() } });
    expect(r.body.error).toContain('שום דבר לא נשמר. שמירה נוספת תחליף');
    expect(drafted()).toEqual(['0 newer page', '2 tue, theirs']);
    // The page that shows the draft still publishes it.
    expect((await open()).draft!.draftVersion).toBe(version);
  });

  it('its next save goes, with the old version or the new one; the week then names the day', async () => {
    for (const next of ['same', 'answered']) {
      const old = await olderPage();
      const r = await tries(old, run(0, 'mine'), run(2, 'tue'));
      expect(r.status).toBe(422);
      expect((await tries(next === 'same' ? old : r.body.weekVersion, run(0, 'mine'), run(2, 'tue'))).status).toBe(200);
      expect(drafted()).toEqual(['0 mine', '2 tue']);
      expect((await open()).toldDays).toEqual([2]);
      db.tables.weekly_plan_versions.length = 0; db.tables.weekly_plans.length = 0;
      await theirs([run(0, 'sun'), run(2, 'tue')]);
    }
  });

  it('another day that is newer too is named by itself', async () => {
    const old = (await open()).weekVersion!;
    await theirs([run(0, 'sun, theirs'), run(2, 'tue, theirs')]);
    await save((await open()).weekVersion, run(0, 'sun, theirs'), run(2, 'tue, theirs'));
    expect((await tries(old, run(0, 'sun, theirs'), run(2, 'tue'))).body.days).toEqual([2]);
    expect((await tries(old, run(0, 'sun'), run(2, 'tue'))).body.days).toEqual([0]);
    expect((await tries(old, run(0, 'sun'), run(2, 'tue'))).status).toBe(200);
  });

  it('days that are not newer in the draft are saved as always', async () => {
    const old = await olderPage();
    expect((await tries(old, run(0, 'mine'), run(2, 'tue, theirs'), run(5, 'fri'))).status).toBe(200);
  });

  it('an app that names no version is never stopped by a save', async () => {
    await olderPage();
    expect((await tries(undefined, run(0, 'mine'), run(2, 'tue'))).status).toBe(200);
  });

  it('a draft from before this was kept: no week to compare with, saved', async () => {
    const old = await olderPage();
    db.tables.weekly_plan_versions.find((v) => v.state === 'draft')!.source = {};
    expect((await tries(old, run(0, 'mine'), run(2, 'tue'))).status).toBe(200);
  });

  it('after a stopped publish, a page that keeps its version and does not read again saves and publishes: told once is enough', async () => {
    const { weekVersion } = await open();
    const { draft } = await save(weekVersion, run(0, 'sun'), run(2, 'mine'));
    await theirs([run(0, 'sun'), run(2, 'theirs')]);
    expect((await publish(draft.draftVersion)).status).toBe(422);
    // The same day again, and another edit of it.
    expect((await tries(weekVersion, run(0, 'sun'), run(2, 'mine'))).status).toBe(200);
    const s = await tries(weekVersion, run(0, 'sun'), run(2, 'mine, longer'));
    expect(s.status).toBe(200);
    expect((await publish(s.body.draft!.draftVersion)).status).toBe(200);
    expect(names()).toEqual(['0 sun', '2 mine, longer']);
  });

  it('the stopped publish told one coach: another one, on an older page, is told too', async () => {
    const old = (await open()).weekVersion!;
    const { draft } = await save(old, run(0, 'sun'), run(2, 'mine'));
    await theirs([run(0, 'sun'), run(2, 'theirs')]);
    expect((await publish(draft.draftVersion)).status).toBe(422);
    who.me = 'coach B';
    expect(await tries(old, run(0, 'sun'), run(2, 'B'))).toMatchObject({ status: 422, body: { days: [2] } });
    expect((await tries(old, run(0, 'sun'), run(2, 'B'))).status).toBe(200);
  });

  it('two coaches stopped one after the other: the week names the days of both', async () => {
    const old = (await open()).weekVersion!;
    await theirs([run(0, 'sun, theirs'), run(2, 'tue, theirs')]);
    await save((await open()).weekVersion, run(0, 'sun, theirs'), run(2, 'tue, theirs'));
    for (const n of [422, 200]) expect((await tries(old, run(0, 'sun, theirs'), run(2, 'tue'))).status).toBe(n);
    who.me = 'coach B';
    for (const n of [422, 200]) expect((await tries(old, run(0, 'sun'), run(2, 'tue'))).status).toBe(n);
    expect((await open()).toldDays).toEqual([0, 2]);
  });

  it('a timed week keeps its hour when a save is stopped', async () => {
    const old = await olderPage();
    const d = db.tables.weekly_plan_versions.find((v) => v.state === 'draft')!;
    Object.assign(d, { state: 'scheduled', publish_at: '2026-10-16T17:00:00Z' });
    expect((await tries(old, run(0, 'mine'), run(2, 'tue'))).status).toBe(422);
    expect(row(d.id)).toMatchObject({ state: 'scheduled', publish_at: '2026-10-16T17:00:00Z' });
  });
});

describe('a page that opens on the plan as it is now, `daysNow` in it, and names that week with its save', () => {
  const added = () => theirs([run(0, 'sun'), run(2, 'tue, theirs'), run(4, 'added')], true);

  it('`weekVersionNow` is of the two together; `weekVersion` stays that of the week without them', async () => {
    const before = (await open()).weekVersion;
    await added();
    const w = await open();
    expect(w.weekVersion).toBe(before);
    expect(w.weekVersionNow).toBe(outNow());
    expect(w.weekVersionNow).not.toBe(before);
  });

  it('with a draft the page shows the draft: not sent', async () => {
    await save((await open()).weekVersion, run(0, 'mine'), run(2, 'tue'));
    await added();
    const w = await open();
    expect(w).toHaveProperty('daysNow');
    expect(w).not.toHaveProperty('weekVersionNow');
  });

  it('a workout added that way, and taken out by the coach, stays out', async () => {
    await added();
    const s = await save((await open()).weekVersionNow, run(0, 'sun'), run(2, 'tue, theirs'));
    expect(s.weekVersion).toBe(outNow());
    expect((await open()).weekVersion).toBe(outNow());
    expect((await publish(s.draft.draftVersion)).status).toBe(200);
    expect(names()).toEqual(['0 sun', '2 tue, theirs']);
  });

  it('a day left alone there, changed once more before the publish: the newest stays, with no stop', async () => {
    await added();
    const s = await save((await open()).weekVersionNow, run(0, 'mine'), run(2, 'tue, theirs'), run(4, 'added'));
    await theirs([run(0, 'sun'), run(2, 'newest'), run(4, 'added')], true);
    expect((await publish(s.draft.draftVersion)).status).toBe(200);
    expect(names()).toEqual(['0 mine', '2 newest', '4 added']);
  });

  it('an app that does not know `daysNow` names the week it shows: the days it never saw stay', async () => {
    await added();
    const s = await save((await open()).weekVersion, run(0, 'mine'), run(2, 'tue'));
    expect((await publish(s.draft.draftVersion)).status).toBe(200);
    expect(names()).toEqual(['0 mine', '2 tue, theirs', '4 added']);
  });

  it('a day both changed: stopped once, and the same version sent again does not stop it a second time', async () => {
    await added();
    const { weekVersionNow } = await open();
    const s = await save(weekVersionNow, run(0, 'sun'), run(2, 'mine'), run(4, 'added'));
    await theirs([run(0, 'sun'), run(2, 'newest'), run(4, 'added')], true);
    expect(await publish(s.draft.draftVersion)).toMatchObject({ status: 422, body: { days: [2] } });
    const again = await save(weekVersionNow, run(0, 'sun'), run(2, 'mine'), run(4, 'added'));
    expect((await publish(again.draft.draftVersion)).status).toBe(200);
    expect(names()).toEqual(['0 sun', '2 mine', '4 added']);
  });
});
