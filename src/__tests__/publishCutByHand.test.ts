import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid, type MemoryDbOptions } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/**
 * PQ-6: a person's publish that stops in the middle (the server is cut, not an error) left the week "published" with no
 * date: no draft to publish again, and nobody told. It is recognised, goes back to being the draft, and the second press
 * is its first: one message and one send for each runner.
 */
const sends = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { athlete: { id: string } }) => { sends.push(o.athlete.id); return { athleteId: o.athlete.id, athleteName: '', status: 'success' }; } }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {} }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const A = uid();
vi.mock('@/lib/plan-builder/route-helpers', async (orig) => ({ ...(await orig<object>()), gate: async () => ({ denied: null, me: 'me', caller: {}, who: A }) }));

const { draftVersionOf } = await import('@/lib/plan-builder/draft-version');
const { claimDraft, defaultOpts, draftFor, publishVersion, publishedFor, runScheduledPlanPublishes, saveDraft, takenDraft, weekState } = await import('@/lib/plan-builder/server');
const { storedWeekVersion } = await import('@/lib/plans/week-guard');
const { notifyAthletes } = await import('@/lib/push');
const { POST } = await import('@/app/api/plan-builder/weeks/[week]/publish/route');

const WEEK = '2026-10-18', T0 = Date.parse('2026-10-11T03:00:00Z');
const run = (dayOfWeek: number, name = 'run') => ({ dayOfWeek, name, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }] });
let fail: MemoryDbOptions['fail'];
const c = () => db.client as never;
const told = () => vi.mocked(notifyAthletes).mock.calls.flatMap(([l]) => l).filter((n) => ['plan_published', 'plan_changed'].includes(n.kind!)).map((n) => `${n.kind} ${n.athleteId}`);
const stored = (id: string) => db.tables.weekly_plan_versions.find((v) => v.id === id)!;
const row = () => db.tables.weekly_plans.find((p) => p.athlete_id === A);
const names = (body: unknown) => (body as { workouts: { name: string }[] }).workouts.map((w) => w.name);
const later = (sec: number) => vi.setSystemTime(Date.now() + sec * 1000);
const tick = () => runScheduledPlanPublishes(c(), new Date());
const save = (...workouts: object[]) => saveDraft(c(), WEEK, { workouts } as never, 'me', A);
const press = async (draftVersion: string | null) => {
  const r = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ mode: 'now', draftVersion }) }) as never, { params: Promise.resolve({ week: WEEK }) });
  return { status: r.status, body: await r.json() };
};
/** Cut right after the week was taken. */
const cutEarly = async (d: Awaited<ReturnType<typeof save>>) => claimDraft(c(), d, draftVersionOf(d)!, { state: 'published', source: { ...d.source, takenAt: new Date().toISOString() } });
/** Cut with the plan written and the version not marked: neither the mark nor the putting back reaches the database. */
const cutLate = async (d: Awaited<ReturnType<typeof save>>) => {
  fail = (q) => (q.table === 'weekly_plan_versions' && q.op === 'update' && !(q.payload as { source?: { takenAt?: string } }).source?.takenAt ? { message: 'cut' } : null);
  await expect(publishVersion(c(), d, defaultOpts(), 'me', draftVersionOf(d))).rejects.toBeTruthy();
  fail = undefined;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  sends.length = 0; fail = undefined;
  vi.mocked(notifyAthletes).mockClear();
  db = createMemoryDb({
    schema: Object.fromEntries(Object.entries((expected as unknown as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)])),
    defaults: { weekly_plans: () => ({ id: uid(), created_at: new Date().toISOString() }), weekly_plan_versions: () => ({ id: uid(), published_at: null, publish_at: null, created_at: new Date().toISOString() }) },
    fail: (q) => fail?.(q),
  });
  db.tables.feature_enablements = [{ feature: 'publish_cut_giveback', scope_type: 'club', scope_id: '*', enabled: true }];
  db.tables.athletes.push({ id: A, coach_id: COACH_ID, name: 'Trainee', garmin_auth: { t: 1 }, is_academy: true, status: 'active', approved: true, group_id: null });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe.each([['before the plan was written', cutEarly], ['after the plan was written', cutLate]])('cut %s', (_n, cut) => {
  it('the page says so, and the clock makes it the draft again; the next publish tells and sends once', async () => {
    const d = await save(run(2));
    await cut(d);
    expect(stored(d.id)).toMatchObject({ state: 'published', published_at: null });
    expect(await weekState(c(), WEEK, 'me', A)).toMatchObject({ publishing: 'running' });
    await tick();
    expect(stored(d.id).state).toBe('published'); // it may still be running
    later(331);
    expect(await weekState(c(), WEEK, 'me', A)).toMatchObject({ publishing: 'cut' });
    await tick();
    expect(await weekState(c(), WEEK, 'me', A)).toMatchObject({ publishing: 'cut', published: null, draft: { id: d.id } });
    expect([told(), sends]).toEqual([[], []]);
    expect(await press(draftVersionOf(d))).toMatchObject({ status: 200, body: { published: true, notified: 1, pushed: 1 } });
    await tick(); later(600); await tick();
    expect([told(), sends]).toEqual([[`plan_published ${A}`], [A]]);
    const s = await weekState(c(), WEEK, 'me', A);
    expect(s).toMatchObject({ published: { id: d.id, published_at: expect.any(String) }, draft: null });
    expect(s).not.toHaveProperty('publishing');
  });

  it('pressed again: "try again" while the first may be running, and published by the press itself after that', async () => {
    const d = await save(run(2));
    await cut(d);
    later(20);
    expect(await press(draftVersionOf(d))).toMatchObject({ status: 409, body: { code: 'week_busy' } });
    later(331);
    expect(await press(draftVersionOf(d))).toMatchObject({ status: 200, body: { published: true } });
    expect(await press(draftVersionOf(d))).toMatchObject({ status: 409, body: { code: 'draft_changed' } });
    expect([told(), sends]).toEqual([[`plan_published ${A}`], [A]]);
  });

  it('a new week saved over it: that one is published, as the first, and has what the cut one changed', async () => {
    const first = await save(run(1, 'old'), run(4, 'old'));
    await publishVersion(c(), first, defaultOpts({ notify: false, push: false }), 'me', draftVersionOf(first));
    later(60);
    const d = await save(run(1, 'new'), run(4, 'old'));
    await cut(d);
    const next = await save(run(1, 'new'), run(4, 'newer'));
    expect(next.id).not.toBe(d.id);
    expect(await press(draftVersionOf(next))).toMatchObject({ status: 200 });
    expect(names(row()!.parsed_workouts)).toEqual(['new', 'newer']);
    expect(stored(d.id).state).toBe('superseded');
    later(400); await tick();
    expect((await publishedFor(c(), WEEK, A))!.id).toBe(next.id);
    expect(await draftFor(c(), WEEK, A)).toBeNull();
    expect(told()).toEqual([`plan_changed ${A}`]);
  });
});

it('a publish that was only slow, with the week given back and published again: it stops, and nobody hears twice', async () => {
  const d = await save(run(2));
  let once = true;
  fail = () => null;
  const slow = publishVersion(new Proxy(db.client as object, { get: (t, k) => {
    const v = (t as Record<string | symbol, unknown>)[k];
    if (k !== 'from') return v;
    return (table: string) => {
      const q = (v as (x: string) => { insert: (...a: unknown[]) => unknown }).call(t, table);
      // The plan row's write is where the first one hangs, while the second does everything.
      if (table !== 'weekly_plans' || !once) return q;
      const insert = q.insert.bind(q);
      q.insert = (...a) => {
        once = false;
        const made = insert(...a) as { select: () => { single: () => Promise<unknown> } };
        return { select: () => ({ single: async () => { later(400); await tick(); await press(draftVersionOf(d)); return made.select().single(); } }) };
      };
      return q;
    };
  } }) as never, d, defaultOpts(), 'me', draftVersionOf(d));
  await expect(slow).rejects.toMatchObject({ code: 'draft_changed' });
  expect([told(), sends]).toEqual([[`plan_published ${A}`], [A]]);
  expect(await publishedFor(c(), WEEK, A)).toMatchObject({ id: d.id, published_at: expect.any(String) });
});

it('a week that waited for its hour and was published now, and cut: it waits for its hour again, or is a draft once that has passed', async () => {
  const d = await save(run(2));
  Object.assign(stored(d.id), { state: 'scheduled', publish_at: new Date(T0 + 3_600_000).toISOString() });
  await cutEarly(await draftFor(c(), WEEK, A) as never);
  later(331); await tick();
  expect(stored(d.id)).toMatchObject({ state: 'scheduled' });
  await cutEarly(await draftFor(c(), WEEK, A) as never);
  later(3_600); await tick();
  expect(stored(d.id)).toMatchObject({ state: 'draft', publish_at: null });
  expect([told(), sends]).toEqual([[], []]);
});

describe('cut after the plan was written: what the runner sees goes back with it', () => {
  const quiet = defaultOpts({ notify: false, push: false });
  const old = async () => { const v = await save(run(1, 'old')); await publishVersion(c(), v, quiet, 'me', draftVersionOf(v)); later(60); return v; };
  const cutThenClock = async (d: Awaited<ReturnType<typeof save>>) => { await cutLate(d); later(331); await tick(); };

  it('no week stood before: the plan row is a draft too, and up again once it is published', async () => {
    const d = await save(run(2));
    await cutThenClock(d);
    expect(row()).toMatchObject({ status: 'draft' });
    expect(await press(draftVersionOf(d))).toMatchObject({ status: 200 });
    expect(row()).toMatchObject({ status: 'pushed' });
    expect([told(), sends]).toEqual([[`plan_published ${A}`], [A]]);
  });
  it('an older week stands: it is the one runners see, until the change is published', async () => {
    const first = await old();
    const d = await save(run(1, 'new'));
    await cutLate(d);
    expect(names(row()!.parsed_workouts)).toEqual(['new']);
    later(331); await tick();
    expect(row()).toMatchObject({ status: 'pushed' });
    expect(names(row()!.parsed_workouts)).toEqual(['old']);
    expect((await publishedFor(c(), WEEK, A))!.id).toBe(first.id);
    expect(await press(draftVersionOf(d))).toMatchObject({ status: 200 });
    expect(names(row()!.parsed_workouts)).toEqual(['new']);
    expect(told()).toEqual([`plan_changed ${A}`]);
  });
  it('a newer draft was saved meanwhile: the older week too, and the newer one has both changes', async () => {
    await old();
    await cutLate(await save(run(1, 'new')));
    const next = await save(run(1, 'new'), run(4, 'newer'));
    later(331); await tick();
    expect(names(row()!.parsed_workouts)).toEqual(['old']);
    expect(await press(draftVersionOf(next))).toMatchObject({ status: 200 });
    expect(names(row()!.parsed_workouts)).toEqual(['new', 'newer']);
  });
  it('the row was changed since by somebody: left as it is', async () => {
    const d = await save(run(2));
    await cutLate(d);
    row()!.parsed_workouts = { workouts: [run(3, 'theirs')] };
    later(331); await tick();
    expect(row()).toMatchObject({ status: 'pushed', parsed_workouts: { workouts: [{ name: 'theirs' }] } });
  });
  it('the same week was up before, with no version: it stays up', async () => {
    const d = await save(run(2));
    await publishVersion(c(), d, quiet, 'me', draftVersionOf(d));
    db.tables.weekly_plan_versions.length = 0;
    // The planner's page says which week it was opened on.
    const again = await saveDraft(c(), WEEK, { workouts: [run(2)] } as never, 'me', A, storedWeekVersion(row()!.parsed_workouts));
    await cutEarly(again);
    later(331); await tick();
    expect(stored(again.id).state).toBe('draft');
    expect(row()).toMatchObject({ status: 'pushed' });
  });
  it("the club's week: the older one stands again too", async () => {
    const club = (...workouts: object[]) => saveDraft(c(), WEEK, { workouts } as never, 'me');
    const first = await club(run(1, 'old'));
    await publishVersion(c(), first, quiet, 'me', draftVersionOf(first));
    later(60);
    await cutLate(await club(run(1, 'new')));
    const clubRow = () => db.tables.weekly_plans.find((p) => !p.athlete_id)!;
    expect(JSON.stringify(clubRow().parsed_workouts)).toContain('"new"');
    later(331); await tick();
    expect(clubRow()).toMatchObject({ status: 'pushed' });
    expect(JSON.stringify(clubRow().parsed_workouts)).toContain('"old"');
    expect(JSON.stringify(clubRow().parsed_workouts)).not.toContain('"new"');
  });
  it.each([['on', true], ['off', false]])('the row was newer than the week that stands (new paces, no version), the switch %s: days nobody touched keep the new paces', async (_s, on) => {
    if (!on) db.tables.feature_enablements = [];
    const first = await save(run(1, 'old'), run(4, 'old pace'));
    await publishVersion(c(), first, quiet, 'me', draftVersionOf(first));
    later(60);
    row()!.parsed_workouts = { workouts: [run(1, 'old'), run(4, 'new pace')] };
    const d = await saveDraft(c(), WEEK, { workouts: [run(1, 'changed'), run(4, 'new pace')] } as never, 'me', A, storedWeekVersion(row()!.parsed_workouts));
    await cutLate(d);
    later(331); await tick();
    expect(names(row()!.parsed_workouts)).toEqual(['changed', 'new pace']);
    expect(await press(draftVersionOf(d))).toMatchObject({ status: 200 });
    expect(names(row()!.parsed_workouts)).toEqual(['changed', 'new pace']);
    expect(names(stored(d.id).body)).toEqual(['changed', 'new pace']);
  });
  it("the club's week was up with no version, and the cut draft is the same: it stays up", async () => {
    const club = () => saveDraft(c(), WEEK, { workouts: [run(1, 'same')] } as never, 'me');
    const first = await club();
    await publishVersion(c(), first, quiet, 'me', draftVersionOf(first));
    db.tables.weekly_plan_versions.length = 0;
    const again = await club();
    await cutEarly(again);
    later(331); await tick();
    expect(stored(again.id).state).toBe('draft');
    expect(db.tables.weekly_plans.find((p) => !p.athlete_id)).toMatchObject({ status: 'pushed' });
  });
  it.each([['the clock', false], ['a second press', true]])("the club's week goes back under the lease its saves take, taken once: %s", async (_n, byPress) => {
    const club = (name: string) => saveDraft(c(), WEEK, { workouts: [run(1, name)] } as never, 'me');
    const first = await club('old');
    await publishVersion(c(), first, quiet, 'me', draftVersionOf(first));
    later(60);
    const d = await club('new');
    await cutLate(d);
    later(331);
    const held = new Set<string>(), asked: string[] = [], during: string[][] = [];
    (db.client as { rpc: unknown }).rpc = async (fn: string, p: { p_name: string }) => {
      if (fn === 'cron_lock_release') { held.delete(p.p_name); return { data: true, error: null }; }
      asked.push(p.p_name);
      const free = !held.has(p.p_name); held.add(p.p_name);
      return { data: free, error: null };
    };
    fail = (q) => { if (q.table === 'weekly_plans' && q.op === 'update') during.push([...held]); return null; };
    if (byPress) await takenDraft(c(), WEEK, null, draftVersionOf(d)); else await tick();
    const lease = `watch-send:club:week-${WEEK}`;
    expect(during).toEqual([[lease]]);
    expect(asked.filter((n) => n === lease)).toHaveLength(1);
    expect(held.size).toBe(0);
    expect(JSON.stringify(db.tables.weekly_plans.find((p) => !p.athlete_id)!.parsed_workouts)).toContain('"old"');
  });
  it('the row can not be read or written: the week is a draft all the same, and publishes', async () => {
    const d = await save(run(2));
    await cutLate(d);
    later(331);
    fail = (q) => (q.table === 'weekly_plans' && q.op === 'update' && (q.payload as { status?: string }).status === 'draft' ? { message: 'down' } : null);
    await tick();
    expect(stored(d.id).state).toBe('draft');
    expect(await press(draftVersionOf(d))).toMatchObject({ status: 200 });
    expect(row()).toMatchObject({ status: 'pushed' });
  });
});

it('the clock gives it back between the look and the write of a second press: the press publishes it, no "changed" answer', async () => {
  const d = await save(run(2));
  await cutLate(d);
  later(331);
  fail = (q) => {
    const source = (q.payload as { source?: { cutAt?: string } } | undefined)?.source;
    if (q.table === 'weekly_plan_versions' && q.op === 'update' && source?.cutAt) { fail = undefined; Object.assign(stored(d.id), { state: 'draft', source }); }
    return null;
  };
  expect(await press(draftVersionOf(d))).toMatchObject({ status: 200, body: { published: true } });
  expect([told(), sends]).toEqual([[`plan_published ${A}`], [A]]);
});

it('a newer draft saved between the look and the write: the cut one, timed or not, does not wait beside it', async () => {
  const d = await save(run(2, 'old'));
  Object.assign(stored(d.id), { state: 'scheduled', publish_at: new Date(T0 + 3_600_000).toISOString() });
  await cutEarly(await draftFor(c(), WEEK, A) as never);
  later(331);
  fail = (q) => {
    if (q.table === 'weekly_plan_versions' && q.op === 'update' && (q.payload as { source?: { cutAt?: string } }).source?.cutAt) {
      fail = undefined;
      db.tables.weekly_plan_versions.push({ ...stored(d.id), id: 'newer', version: 9, state: 'draft', publish_at: null, source: { rev: 'r9' }, body: { workouts: [run(2, 'new')] } });
    }
    return null;
  };
  await tick();
  expect(stored(d.id)).toMatchObject({ state: 'superseded' });
  expect(await draftFor(c(), WEEK, A)).toMatchObject({ id: 'newer' });
  later(3_600); await tick();
  expect([told(), sends, row()]).toEqual([[], [], undefined]);
});

it('the switch is off: the clock leaves it, the page says it was cut, and pressing again publishes it', async () => {
  db.tables.feature_enablements = [];
  const d = await save(run(2));
  await cutLate(d);
  later(331); await tick(); later(7_200); await tick();
  expect(stored(d.id)).toMatchObject({ state: 'published', published_at: null });
  expect(await weekState(c(), WEEK, 'me', A)).toMatchObject({ publishing: 'cut' });
  expect(await press(draftVersionOf(d))).toMatchObject({ status: 200, body: { published: true } });
  expect([told(), sends]).toEqual([[`plan_published ${A}`], [A]]);
});
