import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * Two coaches on the CLUB's week at the same moment, over every door: the plan builder (the app and the web table) and the
 * web planner (/api/plans). What must never happen without a word: somebody's day gone, or an older week put out.
 * Real routes over one in-memory database; synthetic people. Now is Tuesday 2026-12-29, 09:00 in Israel.
 */
const h = vi.hoisted(() => ({ me: 'a', sends: [] as string[] }));
const user = () => ({ athleteId: h.me, role: 'admin', roles: ['admin'], isStaff: true, isSuperUser: true, email: `${h.me}@example.test`, name: h.me });
let db: ReturnType<typeof createMemoryDb>;
let leases: Map<string, string>;
/** How many times the lease of a week is refused, a second passing each time. */
let heldFor = 0;
let down: (q: { table: string; op: string; payload?: unknown }) => boolean = () => false;
let slow: null | ((table: string, op: string, payload: unknown) => Promise<unknown> | null) = null;
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async (o: { plannedWorkouts: ParsedWorkout[] }) => { h.sends.push(o.plannedWorkouts.map((w) => w.name).join(',')); return { status: 'success' }; } }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/push', () => ({ notifyAthlete: async () => ({}), notifyAthletes: async () => [], localesForAthletes: async () => new Map(), subscriptionsForAthletes: async () => [] }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => {} }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => {} }));
vi.mock('@/lib/plans/match-at-publish', () => ({ matchAtPublish: () => {}, PUBLISH_MATCH_LONG_MS: 1 }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {}, ParseTimeoutError: class extends Error {} }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), requireStaffCaller: async () => ({ denied: null, caller: user() }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: user() }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));

const week = await import('@/app/api/plan-builder/weeks/[week]/route');
const publishRoute = await import('@/app/api/plan-builder/weeks/[week]/publish/route');
const copyRoute = await import('@/app/api/plan-builder/weeks/[week]/copy-last/route');
const lockRoute = await import('@/app/api/plan-builder/weeks/[week]/lock/route');
const plans = await import('@/app/api/plans/route');
const { runScheduledPlanPublishes } = await import('@/lib/plan-builder/server');

const WEEK = '2027-01-03', LAST = '2026-12-27';
type Json = Record<string, any>;
const run = (dayOfWeek: number, name: string, over: object = {}): ParsedWorkout => ({ dayOfWeek, name, workoutKey: `day-${dayOfWeek}-part-1-single`, partIndex: 1, partCount: 1, partKind: 'single', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'no_target' }], ...over } as ParsedWorkout);
const at = (w = WEEK) => ({ params: Promise.resolve({ week: w }) });
const req = (method: string, body?: object) => new Request('http://x/w', { method, ...(body ? { body: JSON.stringify(body) } : {}) }) as never;
const said = async (r: Response) => ({ status: r.status, body: await r.json() as Json });
const as = <T>(who: string, f: () => Promise<T>) => { h.me = who; return f(); };
const read = async (who: string, w = WEEK) => (await said(await as(who, () => week.GET(req('GET'), at(w))))).body;
const save = async (who: string, workouts: ParsedWorkout[], more: object = {}) => said(await as(who, () => week.PUT(req('PUT', { body: { workouts }, ...more }), at())));
const publish = async (who: string, more: object = {}) => said(await as(who, () => publishRoute.POST(req('POST', { mode: 'now', overwriteWatch: true, ...more }), at())));
/** What a page that opened now sends with its save and its publish. */
const seen = (s: Json) => ({ draftVersion: s.draft?.draftVersion ?? 'none', publishedId: s.published?.id ?? 'none' });
const planner = async (who: string, method: 'POST' | 'PUT', body: object) => said(await as(who, () => plans[method](new Request('http://x/api/plans', { method, body: JSON.stringify(body) }) as never)));
const row = (w = WEEK) => db.tables.weekly_plans.find((r) => r.week_start_date === w && !r.athlete_id) as Json | undefined;
const list = (p: Json | undefined) => ((p?.group1?.workouts ?? p?.workouts ?? []) as ParsedWorkout[]).map((w) => `${w.dayOfWeek} ${w.name}`);
const out = () => list(row()?.parsed_workouts);
const drafts = () => db.tables.weekly_plan_versions.filter((v) => v.state === 'draft' || v.state === 'scheduled') as Json[];
const liveOnes = () => db.tables.weekly_plan_versions.filter((v) => v.state === 'published') as Json[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T09:00:00+02:00') });
  for (const k of ['info', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  leases = new Map(); slow = null; heldFor = 0; down = () => false; h.me = 'a'; h.sends.length = 0;
  db = createMemoryDb({
    schema: SCHEMA, unique: { weekly_plan_versions: [['week_start', 'version']] },
    defaults: { weekly_plans: () => ({ id: uid(), created_at: new Date().toISOString(), athlete_id: null }), weekly_plan_versions: () => ({ id: uid(), athlete_id: null }) },
    fail: (q) => (down(q) ? { message: 'cut' } : null),
    wait: (q) => slow?.(q.table, q.op, q.payload) ?? null,
  });
  (db.client as unknown as { rpc: unknown }).rpc = async (fn: string, a: { p_name: string; p_holder: string }) => {
    if (fn === 'cron_lock_release') { if (leases.get(a.p_name) === a.p_holder) leases.delete(a.p_name); return { data: true, error: null }; }
    if (heldFor > 0 && a.p_name.includes('week-')) { heldFor -= 1; vi.setSystemTime(Date.now() + 1000); return { data: false, error: null }; }
    if (leases.has(a.p_name)) return { data: false, error: null };
    leases.set(a.p_name, a.p_holder);
    return { data: true, error: null };
  };
  db.tables.groups.push({ id: 'g1', name: 'Group 1', coach_id: COACH_ID, pace_profile: { marathonGoal: 'SUB 2:30' }, created_at: '2026-01-01' });
  db.tables.athletes.push({ id: 'r1', coach_id: COACH_ID, name: 'R', group_id: 'g1', status: 'active', approved: true, is_academy: false, garmin_auth: { t: 1 } });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('save against save, in the builder', () => {
  it('two pages opened on one draft: the second save is refused, and the first one\'s day is there', async () => {
    await save('a', [run(0, 'sun'), run(2, 'tue')]);
    const [a, b] = [await read('a'), await read('b')];
    expect((await save('a', [run(0, 'sun'), run(2, 'a')], seen(a))).status).toBe(200);
    expect(await save('b', [run(0, 'b'), run(2, 'tue')], seen(b))).toMatchObject({ status: 409, body: { code: 'draft_changed' } });
    expect(list(drafts()[0].body)).toEqual(['0 sun', '2 a']);
  });
  it('at the same instant: one is saved, one is told', async () => {
    await save('a', [run(0, 'sun')]);
    const s = seen(await read('a'));
    const both = await Promise.all([save('a', [run(0, 'a')], s), save('b', [run(0, 'b')], s)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(drafts()).toHaveLength(1);
  });
  it('the first save of the week, at the same instant: one draft and not two', async () => {
    const s = seen(await read('a'));
    const both = await Promise.all([save('a', [run(0, 'a')], s), save('b', [run(0, 'b')], s)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(drafts()).toHaveLength(1);
  });
  it('while one holds the week, the other can\'t save, with no version named too (the app on phones today)', async () => {
    expect((await as('a', () => lockRoute.POST(req('POST', {}), at()))).status).toBe(200);
    expect(await save('b', [run(0, 'b')])).toMatchObject({ status: 409, body: { error: 'locked' } });
    expect(drafts()).toHaveLength(0);
  });
  describe('the hold ran out (two minutes) and the save names no version, as apps before 48 save', () => {
    const kept = () => db.tables.weekly_plan_versions.filter((v) => v.source?.kind === 'replaced_unsent') as Json[];
    const later = (min: number) => vi.setSystemTime(new Date(`2026-12-29T09:0${min}:00+02:00`));
    const bothSaved = async () => {
      await as('a', () => lockRoute.POST(req('POST', {}), at()));
      await save('a', [run(0, 'sun'), run(2, 'tue')]);
      later(3);
      await save('b', [run(0, 'sun'), run(2, 'b')], seen(await read('b')));
    };
    it('it is saved, and the other coach\'s week is kept whole, with whose it was', async () => {
      await bothSaved();
      expect(kept()).toHaveLength(0);
      expect((await save('a', [run(0, 'a'), run(2, 'tue')])).status).toBe(200);
      expect(list(drafts()[0].body)).toEqual(['0 a', '2 tue']);
      expect(kept()).toMatchObject([{ state: 'superseded', published_at: null, version: -1, created_by: 'b', source: { savedOver: 'a' } }]);
      expect(list(kept()[0].body)).toEqual(['0 sun', '2 b']);
    });
    it('what is kept is no version of the week: the builder does not show it, and the week goes out as saved', async () => {
      await bothSaved(); await save('a', [run(0, 'a'), run(2, 'tue')]);
      const s = await read('a');
      expect([JSON.stringify(s).includes('2 b'), drafts()[0].version]).toEqual([false, 1]);
      expect((await publish('a')).status).toBe(200);
      expect(out()).toEqual(['0 a', '2 tue']);
      expect(h.sends).toEqual(['a,tue']);
      expect(kept()).toHaveLength(1);
    });
    it('their own save again keeps nothing, and neither does the same week', async () => {
      await save('a', [run(0, 'sun')]); await save('a', [run(0, 'a')]); await save('a', [run(0, 'a2')]);
      await save('b', [run(0, 'a2')]);
      expect(kept()).toHaveLength(0);
    });
    it('to and fro: each week that was written over is kept once', async () => {
      for (const [who, name] of [['a', 'a'], ['b', 'b'], ['a', 'a'], ['b', 'b']]) expect((await save(who, [run(0, name)])).status).toBe(200);
      expect(kept().map((k) => list(k.body)[0]).sort()).toEqual(['0 a', '0 b']);
    });
    it('it could not be kept: not saved, and the other coach\'s week stands', async () => {
      await bothSaved();
      down = (q) => q.table === 'weekly_plan_versions' && q.op === 'insert';
      expect((await save('a', [run(0, 'a'), run(2, 'tue')])).status).toBe(500);
      down = () => false;
      expect(list(drafts()[0].body)).toEqual(['0 sun', '2 b']);
    });
    it('the other coach saves between the look and the write: that save is kept too', async () => {
      await save('a', [run(0, 'sun')]);
      let once = false;
      slow = (table, op) => {
        if (table !== 'weekly_plan_versions' || op !== 'update' || once) return null;
        once = true;
        return save('b', [run(0, 'b')]);
      };
      expect((await save('a', [run(0, 'a')])).status).toBe(200);
      expect(once).toBe(true);
      expect(list(drafts()[0].body)).toEqual(['0 a']);
      expect(kept().map((k) => list(k.body)[0])).toContain('0 b');
    });
    it('a week with its version is saved or refused as before, and nothing is kept', async () => {
      await bothSaved();
      expect((await save('a', [run(0, 'a')], seen(await read('a')))).status).toBe(200);
      expect(kept()).toHaveLength(0);
    });
  });
});

describe('save against publish, and publish against publish', () => {
  it('kept on a phone, sent after the week went out: refused with what it read; the week that is out stays', async () => {
    await save('a', [run(0, 'sun'), run(2, 'tue')]);
    const phone = seen(await read('a'));
    const b = await read('b');
    await save('b', [run(0, 'sun'), run(2, 'b')], seen(b));
    expect((await publish('b', seen(await read('b')))).status).toBe(200);
    expect(await save('a', [run(0, 'old'), run(2, 'tue')], phone)).toMatchObject({ status: 409, body: { code: 'draft_changed' } });
    expect(out()).toEqual(['0 sun', '2 b']);
    expect(drafts()).toHaveLength(0);
  });
  it('kept on a phone, sent with no version named: a new draft beside the week that is out, and runners keep that week', async () => {
    await save('a', [run(0, 'sun'), run(2, 'b')]);
    await publish('b', seen(await read('b')));
    expect((await save('a', [run(0, 'old')])).status).toBe(200);
    expect(out()).toEqual(['0 sun', '2 b']);
    // And the page is told what a publish of it would change.
    expect((await read('a')).diff.changes.length).toBeGreaterThan(0);
  });
  it('a publish of a draft somebody saved since: refused, nothing goes out', async () => {
    await save('a', [run(0, 'sun')]);
    const a = seen(await read('a'));
    await save('b', [run(0, 'b')], a);
    expect(await publish('a', a)).toMatchObject({ status: 409, body: { code: 'draft_changed' } });
    expect([row(), h.sends]).toEqual([undefined, []]);
  });
  it('two publishes at once: one week, one send', async () => {
    await save('a', [run(0, 'sun')]);
    const s = seen(await read('a'));
    const both = await Promise.all([publish('a', s), publish('b', s)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect([liveOnes().length, h.sends]).toEqual([1, ['sun']]);
  });
});

describe('the builder against the web planner', () => {
  const made = async (status: 'draft' | 'pushed', ...w: ParsedWorkout[]) => (await planner('b', 'POST', { coach_id: COACH_ID, week_start_date: WEEK, status, parsed_workouts: { workouts: w } })).body.plan as Json;
  it('the planner sent a week since the draft was read: the draft does not go over it', async () => {
    await save('a', [run(0, 'sun'), run(2, 'tue')]);
    const a = seen(await read('a'));
    await made('pushed', run(0, 'sun'), run(2, 'b'));
    expect(await publish('a', a)).toMatchObject({ status: 409, body: { code: 'draft_changed' } });
    expect(out()).toEqual(['0 sun', '2 b']);
  });
  it('the builder published since the planner read it: the planner\'s save is refused with the day', async () => {
    const p = await made('pushed', run(0, 'sun'), run(2, 'tue'));
    const s = await read('a');
    await save('a', [run(0, 'sun'), run(2, 'a')], seen(s));
    expect((await publish('a', seen(await read('a')))).status).toBe(200);
    expect(await planner('b', 'PUT', { plan_id: p.id, parsed_workouts: { workouts: [run(0, 'b'), run(2, 'tue')] }, weekVersion: p.weekVersion })).toMatchObject({ status: 409, body: { code: 'week_changed', days: [2] } });
    expect(out()).toEqual(['0 sun', '2 a']);
  });

  /** The planner's save is between its look at the week and its write; `then` starts there. */
  const whilePlannerWrites = async (p: Json, workouts: ParsedWorkout[], then: () => Promise<Json>) => {
    let other: Promise<Json> | null = null;
    slow = (table, op, payload) => {
      if (table !== 'weekly_plans' || op !== 'update' || other || !JSON.stringify(payload).includes('"b"')) return null;
      other = then();
      return new Promise((r) => { setTimeout(r, 300); });
    };
    const mine = await planner('b', 'PUT', { plan_id: p.id, parsed_workouts: { workouts }, weekVersion: p.weekVersion });
    return [mine, await other!] as [Json, Json];
  };
  it('at the same instant: whoever is second is told, and the week, its version and the watches say one thing', async () => {
    const p = await made('pushed', run(0, 'sun'), run(2, 'tue'));
    await save('a', [run(0, 'sun'), run(2, 'a')], seen(await read('a')));
    const s = seen(await read('a'));
    h.sends.length = 0;
    const [mine, theirs] = await whilePlannerWrites(p, [run(0, 'b'), run(2, 'tue')], () => publish('a', s));
    expect([mine.status, theirs.status]).toEqual([200, 409]);
    expect(out()).toEqual(['0 b', '2 tue']);
    expect(liveOnes().map((v) => list(v.body))).toEqual([['0 b', '2 tue']]);
    expect(h.sends).toEqual([]);
    // Nothing of the one who was told is lost: it is a draft still.
    expect(list(drafts()[0].body)).toEqual(['0 sun', '2 a']);
  });
  it('the planner saved while the publish was reading who it goes to: the same', async () => {
    const p = await made('pushed', run(0, 'sun'), run(2, 'tue'));
    await save('a', [run(0, 'sun'), run(2, 'a')], seen(await read('a')));
    const s = seen(await read('a'));
    let once = false;
    slow = (table, op) => {
      if (table !== 'athletes' || op !== 'select' || once) return null;
      once = true;
      return planner('b', 'PUT', { plan_id: p.id, parsed_workouts: { workouts: [run(0, 'b'), run(2, 'tue')] }, weekVersion: p.weekVersion });
    };
    const r = await publish('a', s);
    expect([once, r.status]).toEqual([true, 409]);
    expect(out()).toEqual(['0 b', '2 tue']);
    expect(list(drafts()[0].body)).toEqual(['0 sun', '2 a']);
  });
  it('the planner sent a week while one was timed: the timing stops, and the clock does not put the older week over it', async () => {
    await save('a', [run(0, 'sun'), run(2, 'a')]);
    await publish('a', { mode: 'scheduled', publishAt: '2026-12-30T10:00:00Z', ...seen(await read('a')) });
    await made('pushed', run(0, 'sun'), run(2, 'b'));
    expect(await runScheduledPlanPublishes(db.client as never, new Date('2026-12-30T10:01:00Z'))).toEqual([]);
    expect(out()).toEqual(['0 sun', '2 b']);
    expect(drafts()).toMatchObject([{ state: 'draft' }]);
  });
  it('the refusal has the words the app and the web table show, and publishing again after a look goes through', async () => {
    const p = await made('pushed', run(0, 'sun'), run(2, 'tue'));
    await save('a', [run(0, 'sun'), run(2, 'a')], seen(await read('a')));
    const s = seen(await read('a'));
    const [, theirs] = await whilePlannerWrites(p, [run(0, 'b'), run(2, 'tue')], () => publish('a', s));
    expect(theirs).toMatchObject({ status: 409, body: { code: 'draft_changed', error: expect.stringMatching(/לא פורסמה/) } });
    expect((await publish('a', seen(await read('a')))).status).toBe(200);
    expect(out()).toEqual(['0 sun', '2 a']);
  });
  it('the line dropped after the week was written: pressed again it goes out, and is not refused for its own write', async () => {
    db.tables.feature_enablements.push({ feature: 'publish_cut_giveback', scope_type: 'club', scope_id: '*', enabled: true });
    await made('pushed', run(0, 'sun'), run(2, 'tue'));
    await save('a', [run(0, 'sun'), run(2, 'a')], seen(await read('a')));
    const s = seen(await read('a'));
    h.sends.length = 0;
    // Neither the mark nor the putting back reaches the database.
    down = (q) => q.table === 'weekly_plan_versions' && q.op === 'update' && !(q.payload as Json).source?.takenAt;
    expect((await publish('a', s)).status).toBe(500);
    down = () => false;
    expect([out(), h.sends]).toEqual([['0 sun', '2 a'], []]);
    expect(await publish('a', s)).toMatchObject({ status: 409, body: { code: 'week_busy' } }); // the first may still be running
    vi.setSystemTime(Date.now() + 331_000);
    expect(await publish('a', s)).toMatchObject({ status: 200, body: { published: true } });
    expect([out(), h.sends]).toEqual([['0 sun', '2 a'], ['sun,a']]);
  });
  describe('a timed week at its hour, while the planner is saving the same week', () => {
    const DUE = new Date('2026-12-30T10:01:00Z');
    const plannerDraft = () => made('draft', run(0, 'sun'));
    const tick = () => { vi.setSystemTime(DUE); return runScheduledPlanPublishes(db.client as never, DUE); };
    beforeEach(async () => {
      await save('a', [run(0, 'sun'), run(2, 'a')]);
      await publish('a', { mode: 'scheduled', publishAt: '2026-12-30T10:00:00Z', ...seen(await read('a')) });
    });
    it('the save ends within a few seconds: the same run publishes', async () => {
      heldFor = 3;
      expect(await tick()).toEqual([expect.stringMatching(/^planPublish 2027-01-03/)]);
      expect([out(), h.sends]).toEqual([['0 sun', '2 a'], ['sun,a']]);
    });
    // Before the clock takes the week; after that and before it writes it; and with the planner between its look and its write.
    const during = async (when: 'before' | 'after' | 'halfway', status: 'draft' | 'pushed') => {
      const p = await as('b', () => plannerDraft());
      const put = () => planner('b', 'PUT', { plan_id: p.id, status, parsed_workouts: { workouts: [run(0, 'b')] }, weekVersion: p.weekVersion });
      let other: Promise<Json> | null = null;
      slow = (table, op, payload) => {
        const its = JSON.stringify(payload ?? null).includes('"b"');
        if (when === 'halfway' && its && table === 'weekly_plans' && op === 'update') return new Promise((r) => { setTimeout(r, 100); });
        if (other || (when === 'after' ? table !== 'weekly_plan_versions' || op !== 'update' || !JSON.stringify(payload).includes('clockAt') : table !== 'athletes' || op !== 'select')) return null;
        if (when === 'after') { other = Promise.resolve().then(() => new Promise((r) => { setTimeout(r, 0); })).then(put); return null; }
        other = put();
        return when === 'before' ? other : new Promise((r) => { setTimeout(r, 20); });
      };
      const fired = await tick();
      const said = await other!;
      slow = null;
      await tick();
      return { fired, said: said.status };
    };
    it.each([['before'], ['after'], ['halfway']] as const)('the planner keeps a draft (%s): the timed week is up at its hour, and is sent once', async (when) => {
      const { fired } = await during(when, 'draft');
      expect(fired).toEqual([expect.stringMatching(/^planPublish 2027-01-03/)]);
      expect([row()?.status, out(), h.sends]).toEqual(['pushed', ['0 sun', '2 a'], ['sun,a']]);
    });
    it.each([['before'], ['halfway']] as const)('the planner sends a week of its own (%s): that one is up, on the row and on record, and the older one goes to nobody', async (when) => {
      await during(when, 'pushed');
      expect([row()?.status, out(), h.sends]).toEqual(['pushed', ['0 b'], []]);
      expect(list(liveOnes().sort((a, b) => b.version - a.version)[0].body)).toEqual(['0 b']);
    });
    it('the planner sends a week of its own just after it went out: refused, and the timed week stays, sent once', async () => {
      expect((await during('after', 'pushed')).said).toBe(409);
      expect([row()?.status, out(), h.sends]).toEqual(['pushed', ['0 sun', '2 a'], ['sun,a']]);
    });
    it.each([['draft'], ['pushed']] as const)('published by hand before its hour, and refused because the planner saved (%s): it keeps its hour', async (status) => {
      const p = await as('b', () => plannerDraft());
      const s = seen(await read('a'));
      await publish('a', { mode: 'scheduled', publishAt: '2026-12-30T10:00:00Z', ...s });
      const page = seen(await read('a'));
      let once = false;
      slow = (table, op) => {
        if (table !== 'athletes' || op !== 'select' || once) return null;
        once = true;
        return planner('b', 'PUT', { plan_id: p.id, status, parsed_workouts: { workouts: [run(0, 'b')] }, weekVersion: p.weekVersion });
      };
      expect(await publish('a', page)).toMatchObject({ status: 409, body: { code: 'draft_changed' } });
      expect([out(), h.sends]).toEqual([['0 b'], []]);
      expect(drafts()).toMatchObject([{ state: 'scheduled', publish_at: '2026-12-30T10:00:00Z' }]);
    });
    it('a run that died with the lease does not keep the week in: it goes out, once', async () => {
      heldFor = 1000;
      expect(await tick()).toEqual([expect.stringMatching(/^planPublish 2027-01-03/)]);
      await tick();
      expect([out(), h.sends]).toEqual([['0 sun', '2 a'], ['sun,a']]);
    });
  });
  describe('a draft kept in the planner only, and a publish of the builder', () => {
    const kept = () => db.tables.weekly_plan_versions.filter((v) => v.source?.kind === 'replaced_unsent') as Json[];
    it('the builder\'s week goes out, and the planner\'s draft is kept whole', async () => {
      await made('draft', run(0, 'planner draft'));
      const theirs = structuredClone(row()!.parsed_workouts);
      await save('a', [run(2, 'a')], seen(await read('a')));
      expect((await publish('a', seen(await read('a')))).status).toBe(200);
      expect([out(), h.sends]).toEqual([['2 a'], ['a']]);
      expect(kept()).toMatchObject([{ state: 'superseded', published_at: null, version: -1, source: { planId: row()!.id } }]);
      expect(kept()[0].body).toEqual(theirs);
      expect(liveOnes()).toHaveLength(1);
      expect(JSON.stringify(await read('a'))).not.toContain('planner draft');
    });
    it('nothing is kept when nothing is lost: no draft there, the same week, or a week that is out', async () => {
      await save('a', [run(2, 'a')]); await publish('a');
      await save('a', [run(2, 'a2')]); await publish('a');
      expect(kept()).toHaveLength(0);
      db.tables.weekly_plans.length = 0; db.tables.weekly_plan_versions.length = 0;
      await made('draft', run(0, 'same')); await save('a', [run(0, 'same')]); await publish('a');
      expect([out(), kept()]).toEqual([['0 same'], []]);
    });
    it('it could not be kept: the week goes out all the same, once', async () => {
      await made('draft', run(0, 'planner draft'));
      await save('a', [run(2, 'a')]);
      down = (q) => q.table === 'weekly_plan_versions' && q.op === 'insert';
      expect((await publish('a')).status).toBe(200);
      expect([out(), h.sends, kept()]).toEqual([['2 a'], ['a'], []]);
    });
  });
});

describe('last week into this one, over the turn of the year', () => {
  const last = () => [run(0, 'sun'), run(4, 'thu'), run(6, 'long')];
  beforeEach(() => { db.tables.weekly_plan_versions.push({ id: 'v-last', week_start: LAST, athlete_id: null, plan_id: 'p-last', version: 1, body: { workouts: last() }, state: 'published', published_at: '2026-12-26T18:00:00Z', source: {} }); });
  const copy = async (who: string, more: object = {}) => said(await as(who, () => copyRoute.POST(req('POST', more), at())));
  it('27.12-2.1 to 3.1-9.1: the same days of the week, and 31.12 lands on 7.1', async () => {
    const r = await copy('a', seen(await read('a')));
    expect(r).toMatchObject({ status: 200, body: { draft: { week_start: WEEK, state: 'draft' } } });
    expect(list(r.body.draft.body)).toEqual(['0 sun', '4 thu', '6 long']);
    expect((await publish('a', seen(await read('a')))).status).toBe(200);
    expect(row()).toMatchObject({ week_start_date: WEEK, status: 'pushed' });
    expect(out()).toEqual(['0 sun', '4 thu', '6 long']);
    expect(list(db.tables.weekly_plan_versions.find((v) => v.id === 'v-last')!.body as Json)).toEqual(['0 sun', '4 thu', '6 long']);
  });
  it('over a draft somebody saved since: refused, and theirs stays', async () => {
    const a = seen(await read('a'));
    await save('b', [run(1, 'b')], a);
    expect(await copy('a', a)).toMatchObject({ status: 409, body: { code: 'draft_changed' } });
    expect(list(drafts()[0].body)).toEqual(['1 b']);
  });
  it('a week that is only a draft is not copied', async () => {
    db.tables.weekly_plan_versions[0].state = 'draft';
    expect((await copy('a')).status).toBe(404);
  });
});
