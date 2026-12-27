import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * A trainee's draft in the builder, published after somebody else changed the same week (S42b, door B). The publish
 * writes the whole week, so it took the other person's day away. Now a day the draft did not touch goes out as it is by
 * then, and a day both changed stops the publish, by hand or by the clock. Real routes over one in-memory database.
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
let db: ReturnType<typeof createMemoryDb>;
/** The leases of cron_locks (migration 355), as its two functions keep them. */
let leases: Map<string, string>;
/** Runs once, when a publish already holds the week. */
let inside: null | (() => void);
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));

const week = await import('@/app/api/plan-builder/weeks/[week]/route');
const publishRoute = await import('@/app/api/plan-builder/weeks/[week]/publish/route');
const { runScheduledPlanPublishes, writeIndividualWeek } = await import('@/lib/plan-builder/server');
const { notifyAthletes } = await import('@/lib/push');

const A = uid();
const run = (dayOfWeek: number, name: string): ParsedWorkout => ({
  dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }],
} as ParsedWorkout);
const stored = () => db.tables.weekly_plans.filter((r) => r.athlete_id === A && r.week_start_date === WEEK);
const names = () => ((stored()[0]?.parsed_workouts.workouts ?? []) as ParsedWorkout[]).map((w) => `${w.dayOfWeek} ${w.name}`).sort();
const version = (id: string) => db.tables.weekly_plan_versions.find((v) => v.id === id)!;
/** Another coach's save, through the academy's writer. `reprice`: one that leaves the versions, and so a timed week, alone. */
const theirs = (workouts: ParsedWorkout[], reprice = false) =>
  writeIndividualWeek(db.client as never, { athleteId: A, weekStart: WEEK, parsed: { workouts } as never, status: 'pushed', ...(reprice ? { setStatusOnUpdate: false } : {}) });
const req = (method: string, body: object) => new Request(`http://x/w?athleteId=${A}`, { method, body: JSON.stringify(body) }) as never;
const params = { params: Promise.resolve({ week: WEEK }) };
const draft = async (...workouts: ParsedWorkout[]) => {
  const r = await week.PUT(req('PUT', { body: { workouts } }), params);
  expect(r.status).toBe(200);
  return (await r.json()).draft as { id: string; draftVersion: string };
};
const publish = async (d: { draftVersion: string } | null, over: object = {}) => {
  const r = await publishRoute.POST(req('POST', { mode: 'now', overwriteWatch: true, ...(d ? { draftVersion: d.draftVersion } : {}), ...over }), params);
  return { status: r.status, body: await r.json() as { error?: string; code?: string; days?: number[] } };
};
const tick = () => runScheduledPlanPublishes(db.client as never, new Date('2026-10-11T03:00:00Z'));
const timed = (id: string) => Object.assign(version(id), { state: 'scheduled', publish_at: '2026-10-11T02:00:00Z', publish_opts: { notify: true, push: true, overwriteWatch: true } });

beforeEach(async () => {
  leases = new Map(); inside = null;
  db = createMemoryDb({ schema: SCHEMA, unique: { weekly_plan_versions: [['week_start', 'athlete_id', 'version']] }, defaults: { weekly_plans: () => ({ id: uid(), created_at: '2026-10-01T00:00:00Z' }), weekly_plan_versions: () => ({ id: uid() }) } });
  (db.client as unknown as { rpc: unknown }).rpc = async (fn: string, a: { p_name: string; p_holder: string }) => {
    if (fn === 'cron_lock_release') { if (leases.get(a.p_name) === a.p_holder) leases.delete(a.p_name); return { data: true, error: null }; }
    if (leases.has(a.p_name)) return { data: false, error: null };
    leases.set(a.p_name, a.p_holder);
    const once = inside; inside = null; once?.();
    return { data: true, error: null };
  };
  db.tables.athletes.push({ id: A, coach_id: COACH_ID, name: 'Ann', group_id: null, status: 'active', approved: true, is_academy: true, garmin_auth: { t: 1 } });
  await theirs([run(0, 'sun'), run(2, 'tue')]);
  sends.length = 0;
  vi.mocked(notifyAthletes).mockClear();
});

describe.each([['with the draft it saw', true], ['by an app that names no draft', false]])('published now, %s', (_n, named) => {
  const go = (d: { draftVersion: string }) => publish(named ? d : null);

  it('a day somebody else changed or added, that the draft did not touch, goes out as it is now', async () => {
    const d = await draft(run(0, 'sun'), run(2, 'mine'));
    await theirs([run(0, 'sun, theirs'), run(2, 'tue'), run(4, 'theirs')]);
    expect((await go(d)).status).toBe(200);
    expect(names()).toEqual(['0 sun, theirs', '2 mine', '4 theirs']);
    // The version says what was published, and the watch gets that.
    expect(version(d.id)).toMatchObject({ state: 'published', body: { workouts: [{ name: 'sun, theirs' }, { name: 'mine' }, { name: 'theirs' }] } });
    expect(sends).toEqual(['sun, theirs', 'mine', 'theirs']);
    expect(leases.size).toBe(0);
  });

  it('a day somebody else removed stays removed', async () => {
    const d = await draft(run(0, 'sun'), run(2, 'mine'));
    await theirs([run(2, 'tue')]);
    expect((await go(d)).status).toBe(200);
    expect(names()).toEqual(['2 mine']);
  });

  it('a day both changed: refused in words, nothing goes out, a draft again; published again once told, it replaces that day only', async () => {
    const d = await draft(run(0, 'sun'), run(2, 'mine'));
    await theirs([run(0, 'sun, theirs'), run(2, 'theirs')]);
    sends.length = 0;
    const r = await go(d);
    expect(r).toMatchObject({ status: 422, body: { code: 'week_changed', days: [2] } });
    expect(r.body.error).toContain('Ann: יום ג׳');
    expect(r.body.error).toContain('שום דבר לא פורסם');
    expect(names()).toEqual(['0 sun, theirs', '2 theirs']);
    expect(version(d.id)).toMatchObject({ state: 'draft', publish_at: null, body: { workouts: [{ name: 'sun' }, { name: 'mine' }] } });
    expect(sends).toEqual([]);
    expect(notifyAthletes).not.toHaveBeenCalled();
    expect((await go(d)).status).toBe(200);
    expect(names()).toEqual(['0 sun, theirs', '2 mine']);
  });

  it('told about one day, a second change after that stops it again', async () => {
    const d = await draft(run(0, 'mine too'), run(2, 'mine'));
    await theirs([run(0, 'sun'), run(2, 'theirs')]);
    expect((await go(d)).body.days).toEqual([2]);
    await theirs([run(0, 'later'), run(2, 'theirs')]);
    expect((await go(d)).body.days).toEqual([0]);
  });
});

it('the draft is saved again and again: what counts is the week it was begun on', async () => {
  await draft(run(0, 'sun'), run(2, 'mine'));
  await theirs([run(0, 'sun'), run(2, 'theirs')]);
  const d = await draft(run(0, 'sun'), run(2, 'mine, again'));
  expect((await publish(d)).body.days).toEqual([2]);
});

describe('a change the builder never showed, stored without a version before the first save of the draft', () => {
  it('a day the draft did not touch stays', async () => {
    await theirs([run(0, 'sun, theirs'), run(2, 'tue')], true);
    const d = await draft(run(0, 'sun'), run(2, 'mine'));
    expect((await publish(d)).status).toBe(200);
    expect(names()).toEqual(['0 sun, theirs', '2 mine']);
  });

  it('a day it did touch stops the publish', async () => {
    await theirs([run(0, 'sun'), run(2, 'theirs')], true);
    const d = await draft(run(0, 'sun'), run(2, 'mine'));
    expect(await publish(d)).toMatchObject({ status: 422, body: { days: [2] } });
  });

  it('a week that was taken back is what the next draft begins on: no stop', async () => {
    const { unpublish } = await import('@/lib/plan-builder/server');
    await unpublish(db.client as never, WEEK, A);
    const d = await draft(run(0, 'sun'), run(2, 'mine'));
    expect((await publish(d)).status).toBe(200);
    expect(names()).toEqual(['0 sun', '2 mine']);
  });
});

it('the write that makes it a draft again is tried once more', async () => {
  const d = await draft(run(0, 'sun'), run(2, 'mine'));
  await theirs([run(0, 'sun'), run(2, 'theirs')]);
  const real = db.client.from.bind(db.client);
  let lost = 1;
  db.client.from = ((t: string) => {
    const q = real(t) as unknown as { update: (p: Record<string, unknown>) => unknown };
    const update = q.update.bind(q);
    q.update = (p) => {
      if (t !== 'weekly_plan_versions' || p.state !== 'draft' || !lost) return update(p);
      lost -= 1;
      const no: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014' } }).then(ok) };
      for (const m of ['eq', 'is', 'in']) no[m] = () => no;
      return no;
    };
    return q;
  }) as never;
  expect((await publish(d)).status).toBe(422);
  expect(lost).toBe(0);
  expect(version(d.id).state).toBe('draft');
});

it('a first week, and nobody else: as before', async () => {
  db.tables.weekly_plans.length = 0; db.tables.weekly_plan_versions.length = 0;
  const d = await draft(run(1, 'first'));
  expect((await publish(d)).status).toBe(200);
  expect(names()).toEqual(['1 first']);
});

it('a draft from before this was kept is published whole, as it was', async () => {
  const d = await draft(run(2, 'mine'));
  delete version(d.id).source.seen;
  await theirs([run(2, 'theirs'), run(4, 'theirs')]);
  expect((await publish(d)).status).toBe(200);
  expect(names()).toEqual(['2 mine']);
});

describe('the clock', () => {
  it('keeps a day the draft did not touch', async () => {
    const d = await draft(run(0, 'sun'), run(2, 'mine'));
    timed(d.id);
    await theirs([run(0, 'sun, theirs'), run(2, 'tue')], true);
    expect(await tick()).toHaveLength(1);
    expect(names()).toEqual(['0 sun, theirs', '2 mine']);
    expect(version(d.id)).toMatchObject({ state: 'published', body: { workouts: [{ name: 'sun, theirs' }, { name: 'mine' }] } });
  });

  it('a day both changed: nothing goes out, it is a draft with no hour, and the coach hears it at their own publish', async () => {
    const d = await draft(run(0, 'sun'), run(2, 'mine'));
    timed(d.id);
    await theirs([run(0, 'sun'), run(2, 'theirs')], true);
    expect(await tick()).toEqual([]);
    expect(await tick()).toEqual([]);
    expect(version(d.id)).toMatchObject({ state: 'draft', publish_at: null });
    expect(version(d.id).source).not.toHaveProperty('clockAt');
    expect(names()).toEqual(['0 sun', '2 theirs']);
    expect([sends, vi.mocked(notifyAthletes).mock.calls]).toEqual([[], []]);
    expect((await publish(d)).body).toMatchObject({ code: 'week_changed', days: [2] });
    expect((await publish(d)).status).toBe(200);
  });

  it('the week is being saved at that moment: it keeps its hour and goes on the next run', async () => {
    const d = await draft(run(0, 'sun'), run(2, 'mine'));
    timed(d.id);
    leases.set(`watch-send:${A}:week-${WEEK}`, 'other');
    let t = Date.parse('2026-10-11T03:00:00Z');
    const now = vi.spyOn(Date, 'now').mockImplementation(() => (t += 3000));
    try { expect(await tick()).toEqual([]); } finally { now.mockRestore(); }
    expect(version(d.id).state).toBe('scheduled');
    leases.clear();
    expect(await tick()).toHaveLength(1);
    expect(names()).toEqual(['0 sun', '2 mine']);
  });
});

it('the check and the write are one step: a save that starts between them waits, and is not lost', async () => {
  const d = await draft(run(0, 'sun'), run(2, 'mine'));
  let other: Promise<unknown> = Promise.resolve();
  inside = () => { other = theirs([run(5, 'later')]); };
  expect((await publish(d)).status).toBe(200);
  await other;
  expect(names()).toEqual(['5 later']);
  expect(leases.size).toBe(0);
});

it("the club's week is not checked, and its draft keeps nothing of the kind", async () => {
  const { saveDraft } = await import('@/lib/plan-builder/server');
  const d = await saveDraft(db.client as never, WEEK, { workouts: [run(1, 'club')] } as never, 'me');
  expect(version(d.id).source).not.toHaveProperty('seen');
});
