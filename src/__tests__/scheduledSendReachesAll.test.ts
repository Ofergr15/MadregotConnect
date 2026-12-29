// A club week's send does not fit in one run of the clock (60 s): everybody has a line before the
// first send, a run stops taking runners in time, and the next ones go on with the list. Nobody twice.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOW, WEEK, watchWorld } from './helpers/watch-world';
import { forgetHeldHere } from '@/lib/watch/send-lock';

let w: ReturnType<typeof watchWorld>;
const h = vi.hoisted(() => ({ arrived: [] as string[], started: 0, ms: 12_000, dieAfter: Infinity, error: null as string | null, linesFail: false, plans: [] as Array<string | null> }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => ({})), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: vi.fn() }));
vi.mock('@/lib/garmin/push-week', () => ({
  // `dieAfter`: the server is cut while sending; what was in its hands never comes back.
  pushWeekToAthlete: async (o: { athlete: { id: string }; plannedWorkouts: Array<{ name: string }>; planId: string | null }) => {
    if (++h.started > h.dieAfter) await new Promise(() => {});
    await new Promise((r) => setTimeout(r, h.ms));
    if (h.error) return { status: 'failed', error: h.error };
    h.arrived.push(`${o.athlete.id} ${o.plannedWorkouts[0]?.name}`);
    h.plans.push(o.planId);
    return { status: 'success' };
  },
}));

const { defaultOpts, publishVersion, pushSummary, retryPush, runScheduledPlanPublishes, unpublish } = await import('@/lib/plan-builder/server');
const { notifyAthletes } = await import('@/lib/push');
// The clock's publish brings these two in when it runs. Read from the disk that takes real time, and here a run of 300 made-up
// seconds is over in none of it: the first runs would end before the publish began.
await Promise.all([import('@/lib/plan-builder/timed-approval'), import('@/lib/plan-builder/timed-may')]);
const { TICK_SEND_BUDGET_SEC, NOW_SEND_BUDGET_SEC } = await import('@/lib/plan-builder/constants');

const RUNNERS = Array.from({ length: 40 }, (_, i) => `r${String(i).padStart(2, '0')}`);
const db = () => w.client as never;
const lines = (v: string) => w.tables.plan_push_status.filter((r) => r.version_id === v);
const line = (v: string, id: string) => lines(v).find((r) => r.athlete_id === id)!;
const count = (v: string, state: string) => lines(v).filter((r) => r.state === state).length;
const once = (name: string, ids = RUNNERS) => ids.map((id) => `${id} ${name}`);
const got = () => [...h.arrived].sort();
const version = (id: string, n: number, name: string, o: object = {}) => {
  const row = { id, plan_id: null, state: 'draft', week_start: WEEK, athlete_id: null, version: n, body: { workouts: [w.workout(4, name)] }, source: null, publish_at: null, publish_opts: null, published_at: null, published_by: null, created_at: NOW.toISOString(), ...o };
  w.tables.weekly_plan_versions.push(row);
  return row as never;
};
const scheduled = () => version('v1', 1, 'one', { state: 'scheduled', publish_at: new Date(NOW.getTime() - 1000).toISOString(), publish_opts: { notify: false, push: true } });
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const startTick = () => { const at = Date.now(); return runScheduledPlanPublishes(db(), new Date(at), undefined, at + TICK_SEND_BUDGET_SEC * 1000); };
/** One run of the clock and the pause until the next one. Answers how long the run took. */
async function tick() {
  const at = Date.now(); let took: number | null = null;
  void startTick().then(() => { took = Date.now() - at; });
  await later(300_000);
  return took as number | null;
}

beforeEach(() => {
  forgetHeldHere();
  vi.useFakeTimers({ now: NOW }); w = watchWorld();
  Object.assign(h, { arrived: [], started: 0, ms: 12_000, dieAfter: Infinity, error: null, plans: [] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const id of RUNNERS) w.runner(id);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a week published by the clock, 40 runners at 12 seconds each', () => {
  it('reaches everybody once over several runs, and each run ends in time', async () => {
    w.runner('nogarmin', { garmin_auth: null });
    scheduled();
    const took = [await tick()];
    expect(lines('v1')).toHaveLength(41);
    expect(count('v1', 'pending')).toBeGreaterThan(0);
    while (count('v1', 'pending') && took.length < 9) took.push(await tick());
    expect(got()).toEqual(once('one'));
    expect(took.every((ms) => ms !== null && ms < 60_000)).toBe(true);
    expect(count('v1', 'sent')).toBe(40);
    expect(line('v1', 'nogarmin')).toMatchObject({ state: 'skipped', error_code: 'no_garmin', retry_at: null });
    const before = h.started; await tick();
    expect(h.started).toBe(before);
  });

  it('the time is over before the week is published: it stays scheduled, and the next run takes it', async () => {
    scheduled();
    const at = Date.now();
    expect(await runScheduledPlanPublishes(db(), new Date(at), undefined, at)).toContain('planPublishDeferred');
    expect(w.tables.weekly_plan_versions.find((v) => v.id === 'v1')).toMatchObject({ state: 'scheduled' });
    expect(lines('v1')).toEqual([]);
    await tick();
    expect(w.tables.weekly_plan_versions.find((v) => v.id === 'v1')).toMatchObject({ state: 'published' });
    expect(lines('v1')).toHaveLength(40);
  });

  it('a waiting runner is waiting in the coach\'s list, not failed', async () => {
    scheduled();
    void startTick(); await later(1000);
    const s = await pushSummary(db(), 'v1');
    expect(s).toMatchObject({ sent: 0, failed: 0, backoff: 0, reconnect: 0, pending: 40 });
  });

  it('cut half way: everybody still gets it, and who had it does not get it again', async () => {
    scheduled(); h.dieAfter = 6;
    expect(await tick()).toBeNull();
    expect(h.arrived).toHaveLength(6);
    h.dieAfter = Infinity;
    for (let i = 0; i < 6; i++) await tick();
    expect(got()).toEqual(once('one'));
    expect(count('v1', 'sent')).toBe(40);
  });

  it('two runs at the same time share the list', async () => {
    scheduled(); await tick();
    const both = Promise.all([startTick(), startTick()]);
    await later(300_000); await both;
    for (let i = 0; i < 4; i++) await tick();
    expect(got()).toEqual(once('one'));
  });

  it('and a person\'s "send again" in the middle of a run', async () => {
    scheduled(); await tick();
    const both = Promise.all([startTick(), retryPush(db(), 'v1', null, { until: Date.now() + NOW_SEND_BUDGET_SEC * 1000 })]);
    await later(300_000); await both;
    expect(got()).toEqual(once('one'));
  });

  it('a line another run sent after the list was read is not sent again', async () => {
    scheduled(); await tick();
    const waiting = lines('v1').filter((r) => r.state === 'pending').map((r) => String(r.athlete_id));
    Object.assign(line('v1', waiting[0]), { state: 'sent', attempts: 1, retry_at: null });
    const run = retryPush(db(), 'v1', waiting, { due: true });
    await later(300_000); await run;
    expect(h.arrived).not.toContain(`${waiting[0]} one`);
  });
});

describe('"send now"', () => {
  it('longer than its own limit: it stops, and the clock finishes the list', async () => {
    h.ms = 30_000;
    const run = publishVersion(db(), version('v1', 1, 'one'), defaultOpts({ notify: false }), 'coach', null, Date.now() + NOW_SEND_BUDGET_SEC * 1000);
    await later(300_000); await run;
    expect(count('v1', 'pending')).toBeGreaterThan(0);
    for (let i = 0; i < 6; i++) await tick();
    expect(got()).toEqual(once('one'));
  });

  it('while the clock runs beside it', async () => {
    const run = publishVersion(db(), version('v1', 1, 'one'), defaultOpts({ notify: false }), 'coach', null, Date.now() + NOW_SEND_BUDGET_SEC * 1000);
    await later(60_000); await tick(); await run;
    expect(got()).toEqual(once('one'));
  });

  it('goes out even when the lines can\'t be written, and says so in the log', async () => {
    const from = w.client.from;
    w.client.from = (t: string) => {
      const q = from(t);
      if (t === 'plan_push_status') { const up = q.upsert.bind(q); q.upsert = (p: unknown, o: unknown) => (Array.isArray(p) ? { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014' } }).then(ok) } : up(p, o)); }
      return q;
    };
    const run = publishVersion(db(), version('v1', 1, 'one'), defaultOpts({ notify: false }), 'coach');
    await later(300_000); await run;
    expect(got()).toEqual(once('one'));
    expect(console.error).toHaveBeenCalledWith('[plan-builder] push lines not written', 'v1', '57014');
  });
});

describe('a change published while runners still wait', () => {
  const change = async (o: object) => {
    scheduled(); await tick();
    const had = got();
    const run = publishVersion(db(), version('v2', 2, 'two'), defaultOpts({ notify: false, ...o }), 'coach', null, Date.now() + NOW_SEND_BUDGET_SEC * 1000);
    await later(300_000); await run;
    for (let i = 0; i < 4; i++) await tick();
    const ids = had.map((s) => s.split(' ')[0]);
    return { had, rest: RUNNERS.filter((id) => !ids.includes(id)) };
  };

  it('without "overwrite": who waited gets the new week, once; who had the old one is left alone', async () => {
    const { had, rest } = await change({});
    expect(rest.length).toBeGreaterThan(0);
    expect(got()).toEqual([...had, ...once('two', rest)].sort());
    expect(count('v1', 'pending')).toBe(0);
    expect(rest.every((id) => line('v1', id).error_code === 'stale_version')).toBe(true);
  });

  it('with "overwrite": everybody gets the new one, once', async () => {
    const { had } = await change({ overwriteWatch: true });
    expect(got()).toEqual([...had, ...once('two')].sort());
  });

  it('without sending to watches: nothing is sent, and who waited is listed as not sent', async () => {
    const { had, rest } = await change({ push: false });
    expect(got()).toEqual(had);
    expect(lines('v2').map((r) => r.athlete_id).sort()).toEqual(rest);
    expect(lines('v2').every((r) => r.state === 'failed' && r.error_code === 'newer_version')).toBe(true);
  });

  it('in the middle of the old send: the old list stops', async () => {
    scheduled(); void startTick(); await later(13_000);
    const run = publishVersion(db(), version('v2', 2, 'two'), defaultOpts({ notify: false }), 'coach', null, Date.now() + NOW_SEND_BUDGET_SEC * 1000);
    await later(300_000); await run;
    expect(h.arrived.filter((s) => s.endsWith(' one'))).toHaveLength(6);
    expect(h.arrived.map((s) => s.split(' ')[0]).sort()).toEqual(RUNNERS);
  });
});

it('a line the clock closed as replaced, just before the change took over the waiting ones, is not lost', async () => {
  scheduled(); await tick();
  const waiting = lines('v1').filter((r) => r.state === 'pending').map((r) => String(r.athlete_id));
  Object.assign(line('v1', waiting[0]), { state: 'skipped', error_code: 'stale_version', retry_at: null });
  const run = publishVersion(db(), version('v2', 2, 'two'), defaultOpts({ notify: false }), 'coach', null, Date.now() + NOW_SEND_BUDGET_SEC * 1000);
  await later(300_000); await run;
  expect(h.arrived.filter((s) => s.endsWith(' two')).sort()).toEqual(once('two', waiting));
});

it('a week marked replaced stops the list even before its waiting lines are closed', async () => {
  scheduled(); void startTick(); await later(13_000);
  w.tables.weekly_plan_versions.find((v) => v.id === 'v1')!.state = 'superseded';
  await later(60_000);
  expect(h.arrived).toHaveLength(6);
});

describe('two weeks due in the same run: the second one is looked at again before it goes', () => {
  // The first week ends in time: with no time left the second one is only put off, and nothing is looked at.
  // A person's week goes to the watch of an academy trainee only, so r00 is one here: otherwise nothing could arrive.
  beforeEach(() => { h.ms = 1000; w.tables.athletes.find((a) => a.id === 'r00')!.is_academy = true; });
  const trainee = (o: object = {}) => version('t1', 1, 'mine', { state: 'scheduled', athlete_id: 'r00', source: { rev: 'a' }, publish_at: new Date(NOW.getTime() - 1000).toISOString(), publish_opts: { notify: false, push: true }, ...o });
  const second = () => w.tables.weekly_plan_versions.find((v) => v.id === 't1')!;
  it.each([
    ['cancelled', { state: 'draft', publish_at: null }],
    ['moved to later', { publish_at: new Date(NOW.getTime() + 3_600_000).toISOString() }],
    ['saved again', { source: { rev: 'b' } }],
    ['already published by a person', { state: 'published' }],
  ])('%s: not published by this run', async (_name, change) => {
    scheduled(); trainee();
    const run = startTick(); await later(5000);
    Object.assign(second(), change);
    await later(60_000);
    expect(await run).not.toContain(`planPublish ${WEEK} athlete r00 v1`);
    expect(h.arrived).not.toContain('r00 mine');
  });
  it('unchanged: published', async () => {
    scheduled(); trainee();
    const run = startTick(); await later(60_000);
    expect(await run).toContain(`planPublish ${WEEK} athlete r00 v1`);
    expect(h.arrived).toContain('r00 mine');
  });
});

describe('the clock takes the week before it tells anybody', () => {
  beforeEach(() => { h.ms = 10; vi.mocked(notifyAthletes).mockClear(); });
  const told = () => vi.mocked(notifyAthletes).mock.calls.flatMap(([l]) => (l as Array<{ kind: string }>).filter((x) => x.kind === 'plan_published'));
  const loud = () => version('v1', 1, 'one', { state: 'scheduled', publish_at: new Date(NOW.getTime() - 1000).toISOString(), publish_opts: { notify: true, push: true } });
  const state = () => w.tables.weekly_plan_versions.find((v) => v.id === 'v1')!.state;
  /** The writes that take the week and mark it published: `act` runs before each, and with `fails` they answer an error. `last`: only the mark. */
  const onMark = (act: () => void, fails: boolean, last = false) => {
    const from = w.client.from; let on = true;
    w.client.from = (t: string) => {
      const q = from(t);
      if (t === 'weekly_plan_versions') {
        const update = q.update.bind(q);
        q.update = (p: { state?: string; published_at?: string | null }) => {
          if (!on || p.state !== 'published' || (last && !p.published_at)) return update(p);
          act();
          if (!fails) return update(p);
          const bad: never = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) : () => bad) }) as never;
          return bad;
        };
      }
      return q;
    };
    return () => { on = false; };
  };

  it('marking it fails: nobody is told or sent to, and the next run does it, once', async () => {
    loud();
    const heal = onMark(() => {}, true);
    await tick(); await tick();
    expect([told().length, h.arrived.length, state()]).toEqual([0, 0, 'scheduled']);
    heal();
    await tick(); await tick();
    expect(told()).toHaveLength(40);
    expect(got()).toEqual(once('one'));
  });

  it('the run dies right after the week is marked: everybody is on the list, and the next runs send it, once', async () => {
    loud();
    const from = w.client.from; let dead = false;
    w.client.from = (t: string) => {
      const q = from(t);
      if (dead) return new Proxy({}, { get: (_t, k, self) => (k === 'then' ? () => {} : () => self) });
      if (t === 'weekly_plan_versions') { const update = q.update.bind(q); q.update = (p: { state?: string; published_at?: string | null }) => { const u = update(p); if (p.state === 'published' && p.published_at) { const then = u.then.bind(u); u.then = (ok: (v: unknown) => unknown) => then((v: unknown) => { dead = true; return ok(v); }); } return u; }; }
      return q;
    };
    expect(await tick()).toBeNull();
    w.client.from = from;
    expect([state(), h.arrived.length, (await pushSummary(db(), 'v1')).pending]).toEqual(['published', 0, 40]);
    for (let i = 0; i < 3; i++) await tick();
    expect(got()).toEqual(once('one'));
  });

  it('lines of a try that stopped wait for the publish, and are dropped when it goes without the watch', async () => {
    loud();
    const heal = onMark(() => {}, true, true);
    await tick(); await tick();
    expect(count('v1', 'pending')).toBe(40);
    heal();
    Object.assign(w.tables.weekly_plan_versions.find((v) => v.id === 'v1')!, { publish_opts: { notify: false, push: false } });
    await tick(); await tick();
    expect([state(), h.arrived.length, lines('v1').length]).toEqual(['published', 0, 0]);
  });

  it('a published week without its last write: the clock leaves its lines waiting', async () => {
    loud();
    onMark(() => {}, true, true);
    await tick(); await tick();
    expect(count('v1', 'pending')).toBe(40);
    // As a person's publish that has not finished: without the clock's own mark, so it is not given back either.
    Object.assign(w.tables.weekly_plan_versions.find((v) => v.id === 'v1')!, { state: 'published', published_at: null, source: null });
    await tick();
    expect([h.arrived.length, count('v1', 'pending'), state()]).toEqual([0, 40, 'published']);
  });

  it('saved again while who it goes to was read: the older week does not reach the runners\' screens', async () => {
    loud();
    const from = w.client.from; let done = false;
    w.client.from = (t: string) => {
      if (t === 'athletes' && !done) { done = true; Object.assign(w.tables.weekly_plan_versions.find((v) => v.id === 'v1')!, { state: 'draft', publish_at: null, source: { rev: 'new' } }); }
      return from(t);
    };
    await tick();
    expect([done, state(), told().length, h.arrived.length, w.tables.weekly_plans.length]).toEqual([true, 'draft', 0, 0, 0]);
  });

  it('a person published it in the same moment: the clock tells and sends nothing', async () => {
    loud();
    onMark(() => { w.tables.weekly_plan_versions.find((v) => v.id === 'v1')!.state = 'published'; }, false);
    await tick();
    expect([told().length, h.arrived.length]).toEqual([0, 0]);
  });
});

describe('a coach acts in the moment the clock publishes the week', () => {
  beforeEach(() => { h.ms = 10; vi.mocked(notifyAthletes).mockClear(); });
  type Patch = { state?: string; published_at?: string | null };
  const v1 = () => w.tables.weekly_plan_versions.find((v) => v.id === 'v1')!;
  const told = () => vi.mocked(notifyAthletes).mock.calls.flatMap(([l]) => l as unknown[]).length;
  const due = () => version('v1', 1, 'one', { state: 'scheduled', source: { rev: 'a' }, publish_at: new Date(NOW.getTime() - 1000).toISOString(), publish_opts: { notify: true, push: true } });
  /** What the runners have: the week's one row. */
  const shown = () => w.tables.weekly_plans.filter((p) => p.athlete_id == null).map((p) => `${(p.parsed_workouts as { workouts: Array<{ name: string }> }).workouts[0].name} ${p.status}`);
  /** `act` runs once, just before the first write to `table` that `when` picks. `cut`: that write never answers. `fails`: it answers an error. */
  const before = (table: string, when: (p: Patch) => boolean, act: () => void, how: 'cut' | 'fails' | null = null) => {
    const from = w.client.from; let on = true;
    w.client.from = (t: string) => {
      const q = from(t);
      if (t !== table) return q;
      for (const op of ['insert', 'update'] as const) {
        const real = q[op].bind(q);
        q[op] = (p: Patch) => {
          if (!on || !when(p)) return real(p);
          on = false; act();
          if (!how) return real(p);
          const dead: never = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => (how === 'cut' ? undefined : Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok)) : () => dead) }) as never;
          return dead;
        };
      }
      return q;
    };
  };
  const taking = (p: Patch) => p.state === 'published';
  const finishing = (p: Patch) => p.state === 'published' && !!p.published_at;

  it.each([
    ['cancelled it', { state: 'draft', publish_at: null }, 'draft'],
    ['saved it', { state: 'draft', publish_at: null, source: { rev: 'b' } }, 'draft'],
    ['saved it and set the hour again', { source: { rev: 'b' } }, 'scheduled'],
    ['published it', { state: 'published' }, 'published'],
  ])('%s just before the clock takes it: the runners still have the week they had', async (_n, change, state) => {
    w.plan(null, [4], 'before'); due();
    before('weekly_plan_versions', taking, () => { Object.assign(v1(), change); });
    void startTick(); await later(20_000);
    expect(shown()).toEqual(['before pushed']);
    expect(v1().state).toBe(state);
    expect([told(), h.arrived.length]).toEqual([0, 0]);
  });

  it('saved just after the clock took it: the timed week goes out whole, and the save is the next version', async () => {
    due();
    before('weekly_plans', () => true, () => {
      expect(v1()).toMatchObject({ state: 'published', published_at: null });
      version('v2', 2, 'two');
    });
    await tick();
    expect(shown()).toEqual(['one pushed']);
    expect(v1().published_at).toBeTruthy();
    expect(got()).toEqual(once('one'));
    expect(w.tables.weekly_plan_versions.find((v) => v.id === 'v2')!.state).toBe('draft');
  });

  it('taken back just after the clock took it: nobody has it, and nobody is told', async () => {
    w.plan(null, [4], 'before'); due();
    before('weekly_plans', () => true, () => { v1().state = 'unpublished'; });
    await tick(); await tick();
    expect(shown()).toEqual(['one draft']);
    expect([told(), h.arrived.length, v1().state]).toEqual([0, 0, 'unpublished']);
  });

  it.each([['taken back', null], ['another week published over it', 'two']])('%s, and then the week is saved by somebody before the clock undoes its own write: their week stays', async (_n, stands) => {
    due();
    before('weekly_plans', () => true, () => {
      if (stands) version('v2', 2, stands, { state: 'published', published_at: NOW.toISOString() });
      else v1().state = 'unpublished';
      // Right after the clock's own write, before it looks which week stands: their version is not recorded yet.
      const from = w.client.from; let on = true;
      w.client.from = (table: string) => {
        if (on && table === 'weekly_plan_versions' && shown()[0] === 'one pushed') {
          on = false;
          const row = w.tables.weekly_plans.find((p) => p.athlete_id == null)!;
          row.parsed_workouts = { workouts: [{ ...(row.parsed_workouts as { workouts: object[] }).workouts[0], name: 'theirs' }] };
        }
        return from(table);
      };
    });
    await tick();
    expect(shown()).toEqual(['theirs pushed']);
    expect([told(), h.arrived.length]).toEqual([0, 0]);
  });

  it('another week published over it just after the clock took it: that one stands', async () => {
    due();
    before('weekly_plans', () => true, () => { version('v2', 2, 'two', { state: 'published', published_at: NOW.toISOString() }); });
    await tick(); await tick();
    expect(shown()).toEqual(['two pushed']);
    expect([told(), h.arrived.length, v1().state]).toEqual([0, 0, 'superseded']);
  });

  it.each([['before the week was written', 'weekly_plans', () => true], ['after it was written', 'weekly_plan_versions', finishing]] as const)('the run is cut %s: the next one does it, once', async (_n, table, when) => {
    due();
    before(table, when, () => {}, 'cut');
    expect(await tick()).toBeNull();
    expect([told(), h.arrived.length]).toEqual([0, 0]);
    await tick(); await tick();
    expect(shown()).toEqual(['one pushed']);
    expect(got()).toEqual(once('one'));
    expect(told()).toBe(40);
  });

  it('a coach presses "send again" after a cut run: nothing goes before the week is finished, then each runner gets it once, on its plan', async () => {
    due();
    before('weekly_plan_versions', finishing, () => {}, 'cut');
    expect(await tick()).toBeNull();
    expect(count('v1', 'pending')).toBe(40);
    for (const ids of [null, ['r00']]) {
      const again = retryPush(db(), 'v1', ids); await later(20_000);
      expect(await again).toMatchObject({ pending: 40, sent: 0 });
    }
    expect(h.arrived).toEqual([]);
    await tick(); await tick();
    expect(got()).toEqual(once('one'));
    // The plan is what push-week writes the delivery row by.
    const plan = w.tables.weekly_plans.find((p) => p.athlete_id == null)!.id;
    expect(h.plans.every((id) => id === plan)).toBe(true);
  });

  it('the last write of it fails: it stays taken, so nobody can cancel a week the runners see, and the next run finishes it', async () => {
    due();
    before('weekly_plan_versions', finishing, () => {}, 'fails');
    void startTick(); await later(20_000);
    expect(shown()).toEqual(['one pushed']);
    expect(v1()).toMatchObject({ state: 'published', published_at: null });
    expect(told()).toBe(0);
    await later(280_000); await tick();
    expect(got()).toEqual(once('one'));
    expect(told()).toBe(40);
  });

  describe('a person publishes another week while the timed one is taken and not finished', () => {
    /** The last write of the timed week failed. */
    const stuck = async () => {
      due();
      before('weekly_plan_versions', finishing, () => {}, 'fails');
      void startTick(); await later(20_000);
      expect(v1()).toMatchObject({ state: 'published', published_at: null });
    };
    const publishTwo = async (o: object = {}) => { const run = publishVersion(db(), version('v2', 2, 'two'), defaultOpts(o), 'coach'); await later(20_000); await run; };
    const states = () => w.tables.weekly_plan_versions.map((v) => `${v.id} ${v.state}`).sort();

    it('it is the week\'s first: everybody is told and gets it on the watch, once', async () => {
      await stuck(); await publishTwo();
      expect(states()).toEqual(['v1 superseded', 'v2 published']);
      await later(300_000); await tick();
      expect(got()).toEqual(once('two'));
      expect(told()).toBe(40);
      expect(shown()).toEqual(['two pushed']);
    });

    it('over an older week that did go out: a change of that one, and only the new week stands', async () => {
      version('v0', 0, 'zero', { state: 'published', published_at: '2026-12-19T00:00:00Z' });
      await stuck(); await publishTwo({ overwriteWatch: true });
      await later(300_000); await tick();
      expect(states()).toEqual(['v0 superseded', 'v1 superseded', 'v2 published']);
      expect(got()).toEqual(once('two'));
    });
  });

  it('given back and then taken by a person: the clock leaves it alone', async () => {
    w.plan(null, [4], 'before'); due();
    before('weekly_plans', () => true, () => {}, 'fails');
    void startTick(); await later(20_000);
    expect(v1()).toMatchObject({ state: 'scheduled', source: { rev: 'a' } });
    expect(v1().source).not.toHaveProperty('clockAt');
    v1().state = 'published'; // claimDraft, whose last write has not come yet
    await later(280_000); await tick();
    expect(v1()).toMatchObject({ state: 'published', published_at: null });
    expect([told(), h.arrived.length]).toEqual([0, 0]);
  });

  it('writing the week fails: it waits for its hour again, and the next run does it', async () => {
    w.plan(null, [4], 'before'); due();
    before('weekly_plans', () => true, () => {}, 'fails');
    void startTick(); await later(20_000);
    expect(shown()).toEqual(['before pushed']);
    expect(v1().state).toBe('scheduled');
    await later(280_000); await tick();
    expect(shown()).toEqual(['one pushed']);
    expect(got()).toEqual(once('one'));
  });

  it.each([
    ['taken a moment ago, by a run beside this one', { clockAt: NOW.toISOString() }],
    ['taken by a person', { rev: 'a' }],
  ])('a week without its last write, %s, is left alone', async (_n, source) => {
    version('v1', 1, 'one', { state: 'published', source, publish_at: new Date(NOW.getTime() - 1000).toISOString() });
    void startTick(); await later(20_000);
    expect(v1()).toMatchObject({ state: 'published', published_at: null });
    expect([told(), h.arrived.length]).toEqual([0, 0]);
  });
});

it('a week taken back stops, also for the run that is sending it', async () => {
  scheduled(); void startTick(); await later(13_000);
  await unpublish(db(), WEEK);
  await later(300_000); await tick();
  expect(h.arrived).toHaveLength(6);
  expect(count('v1', 'pending')).toBe(0);
});

it('a retry whose time came goes before a long waiting list', async () => {
  scheduled(); await tick();
  const [a, b] = lines('v1').filter((r) => r.state === 'pending').slice(-2).map((r) => String(r.athlete_id));
  Object.assign(line('v1', a), { state: 'backoff', attempts: 1, retry_at: new Date(Date.now() - 1000).toISOString() });
  Object.assign(line('v1', b), { state: 'pending', attempts: 1, retry_at: new Date(Date.now() - 1000).toISOString() });
  const n = h.arrived.length;
  await tick();
  expect(h.arrived[n]).toBe(`${a} one`);
  expect(h.arrived).not.toContain(`${b} one`); // a send that did not end may be what cuts the runs: last
});

it('a waiting runner who left the packs has the line closed by the clock', async () => {
  scheduled(); await tick();
  const id = String(lines('v1').find((r) => r.state === 'pending')!.athlete_id);
  w.tables.athletes.find((a) => a.id === id)!.group_id = null;
  await tick();
  expect(line('v1', id)).toMatchObject({ state: 'skipped', error_code: 'not-in-pace-group', retry_at: null });
  expect(h.arrived).not.toContain(`${id} one`);
});

it('the clock counts its limit from the start of its whole run', () => {
  const route = readFileSync('src/app/api/cron/tick/route.ts', 'utf8');
  expect(route).toContain('startedAt + TICK_SEND_BUDGET_SEC * 1000');
  // And goes last: what else is due at that hour does not wait for the watches.
  const at = route.indexOf('await runScheduledPlanPublishes(');
  for (const other of ['sendEveningWatchReminders(supabase', 'sendMeetupReminders(supabase', 'dispatchScheduledMoments(supabase', 'runWeekSummaryPushes(supabase']) expect(route.indexOf(other)).toBeLessThan(at);
  expect(TICK_SEND_BUDGET_SEC).toBeLessThanOrEqual(40);
});
