// A week published again only to mark a workout as important, while runners wait to be tried again: they keep their
// turn, tries and reason on the new version, and nobody gets the workout twice. So they do over a
// real change that goes to watches, and then get the new week. Published without the watch, a real change closes them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOW, WEEK, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
type Sent = { id: string; name: string; beside: boolean; notify?: boolean };
const h = vi.hoisted(() => ({ sent: [] as Sent[], result: { status: 'success' } as Record<string, unknown>, gate: null as Promise<void> | null }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => ({})), notifyAthletes: vi.fn(async () => []) }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: vi.fn() }));
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async (o: { athlete: { id: string }; plannedWorkouts: Array<{ name: string }>; neverBeside: boolean; notify?: boolean }) => {
    h.sent.push({ id: o.athlete.id, name: o.plannedWorkouts[0]?.name, beside: !o.neverBeside, notify: o.notify });
    const r = h.result; await h.gate; return r;
  },
}));

const { defaultOpts, publishVersion, pushSummary, retryPush, runScheduledPlanPublishes } = await import('@/lib/plan-builder/server');
const { draftVersionOf } = await import('@/lib/plan-builder/draft-version');
const db = () => w.client as never;
const at = (sec: number) => new Date(NOW.getTime() + sec * 1000).toISOString();
const line = (v: string, id = 'a') => w.tables.plan_push_status.find((r) => r.version_id === v && r.athlete_id === id);
const status = (id: string, state: string, o: object = {}, v = 'v1') => w.tables.plan_push_status.push({ athlete_id: id, version_id: v, state, error_code: null, error: null, attempts: 3, retry_at: at(600), updated_at: at(-60), ...o });
const DOWN = { error_code: 'garmin_down', error: 'Garmin 503' };
const version = (n: number, o: object = {}, workout: object = {}) => {
  const row = { id: `v${n}`, plan_id: null, state: 'draft', week_start: WEEK, athlete_id: null as string | null, version: n, body: { workouts: [{ ...w.workout(4, 'טמפו'), ...workout }] }, source: null, publish_at: null, publish_opts: null, published_at: null, published_by: null, created_by: null, created_at: at(-7200), ...o };
  w.tables.weekly_plan_versions.push(row);
  return row as never;
};
const MARK = { important: true }, OTHER = { name: 'חזרות' };
const publish = (n: number, workout: object, o: object = {}, who: string | null = null) => publishVersion(db(), version(n, { athlete_id: who }, workout), defaultOpts({ notify: false, push: false, ...o }), 'coach');
const tick = (sec: number) => { vi.setSystemTime(at(sec)); return runScheduledPlanPublishes(db(), new Date(at(sec))); };
const sentTo = () => h.sent.map((s) => s.id).sort();
const fail = (hit: (q: { table: string; op: string; arg: unknown }) => boolean) => {
  const from = w.client.from.bind(w.client);
  w.client.from = (t: string) => new Proxy(from(t), { get: (q, k) => {
    const f = q[k as never] as unknown;
    if (typeof f !== 'function') return f;
    return (...a: unknown[]) => {
      if (!hit({ table: t, op: String(k), arg: a[0] })) return (f as (...x: unknown[]) => unknown).apply(q, a);
      const none = { select: () => none, eq: () => none, then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) };
      return none;
    };
  } });
  return () => { w.client.from = from; };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld();
  Object.assign(h, { sent: [], result: { status: 'success' }, gate: null });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  for (const id of ['a', 'b']) w.runner(id);
  version(1, { state: 'published', published_at: at(-3600), publish_opts: { notify: true, push: true } });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('only marks, while a retry waits', () => {
  it.each([[false], [true]])('push %s: the line moves as it was, and is sent once when its time comes', async (push) => {
    status('a', 'backoff', DOWN); status('b', 'sent', { retry_at: null });
    await publish(2, MARK, { push });
    expect(line('v2')).toMatchObject({ state: 'backoff', attempts: 3, retry_at: at(600), ...DOWN });
    expect(line('v1')).toMatchObject({ state: 'skipped', error_code: 'stale_version', retry_at: null });
    await tick(300);
    expect(h.sent).toEqual([]);
    await tick(601); await tick(1200);
    expect(h.sent).toEqual([{ id: 'a', name: 'טמפו', beside: false, notify: undefined }]);
    expect(line('v2')).toMatchObject({ state: 'sent', attempts: 4 });
    expect(line('v1', 'b')).toMatchObject({ state: 'sent' });
  });

  it('a trainee’s week with "update the watches": the retry keeps its turn, and is not also sent now', async () => {
    w.tables.weekly_plan_versions[0].athlete_id = 'a';
    w.tables.athletes.find((x) => x.id === 'a')!.is_academy = true;
    status('a', 'backoff', DOWN);
    await publish(2, MARK, { push: true, overwriteWatch: true }, 'a');
    expect(h.sent).toEqual([]);
    expect(line('v2')).toMatchObject({ state: 'backoff', attempts: 3, ...DOWN });
    await tick(601);
    expect(h.sent).toMatchObject([{ id: 'a', beside: false }]);
  });

  it('a timed publish that wrote its list first: the retry stays a retry', async () => {
    w.tables.weekly_plan_versions[0].athlete_id = 'a';
    w.tables.athletes.find((x) => x.id === 'a')!.is_academy = true;
    status('a', 'backoff', DOWN);
    version(2, { state: 'scheduled', athlete_id: 'a', publish_at: at(-1), publish_opts: { notify: false, push: true, overwriteWatch: true } }, MARK);
    await tick(0);
    expect(line('v2')).toMatchObject({ state: 'backoff', attempts: 3, ...DOWN });
    expect(h.sent).toEqual([]);
  });

  it('nothing sent to watches: who had not had a first turn still gets the week, once', async () => {
    status('a', 'pending', { attempts: 0 });
    await publish(2, MARK);
    expect(line('v2')).toMatchObject({ state: 'pending', attempts: 0 });
    await tick(60); await tick(700);
    expect(sentTo()).toEqual(['a']);
  });

  it('marked twice, and a send cut half way: carried on', async () => {
    status('a', 'backoff'); status('b', 'pending', { retry_at: at(300) });
    await publish(2, MARK); vi.setSystemTime(at(5)); await publish(3, {});
    expect(line('v3')).toMatchObject({ state: 'backoff', attempts: 3 });
    expect(line('v1', 'b')).toMatchObject({ state: 'pending', attempts: 3 });
    await tick(601); await tick(602);
    expect(sentTo()).toEqual(['a', 'b']);
    expect([line('v3')?.state, line('v3', 'b')?.state]).toEqual(['sent', 'sent']);
  });

  it('the new line is not written: the old one is back, and the clock carries it', async () => {
    status('a', 'backoff', DOWN);
    const mend = fail((q) => q.table === 'plan_push_status' && q.op === 'upsert');
    await publish(2, MARK);
    mend();
    expect(line('v2')).toBeUndefined();
    expect(line('v1')).toMatchObject({ state: 'backoff', attempts: 3, retry_at: at(600), ...DOWN });
    expect(await tick(601)).toEqual(['planPushRetryCarried 1']);
    await tick(602);
    expect(h.sent).toMatchObject([{ id: 'a', beside: false }]);
  });
});

describe('the clock at the same moment', () => {
  const during = async (result: object) => {
    let open = () => {};
    h.gate = new Promise((r) => { open = r; }); h.result = result as never;
    status('a', 'backoff', { attempts: 1, retry_at: at(-1) });
    const run = tick(0);
    while (!h.sent.length) await new Promise((r) => setTimeout(r, 1));
    await publish(2, MARK);
    expect(line('v2')).toBeUndefined();
    open(); await run; h.gate = null; h.result = { status: 'success' };
  };
  it('has the runner in its hands: sent once, by it', async () => {
    await during({ status: 'success' });
    await tick(600); await tick(1200);
    expect(h.sent).toHaveLength(1);
    expect(line('v1')).toMatchObject({ state: 'sent' });
  });
  it('takes the runner between the read of the line and its closing: it is theirs, and nothing is written twice', async () => {
    status('a', 'backoff');
    let taken = false;
    fail((q) => {
      if (!taken && q.table === 'plan_push_status' && q.op === 'update' && (q.arg as { error?: unknown }).error === null) { taken = true; Object.assign(line('v1')!, { state: 'pending', attempts: 4, retry_at: at(360) }); }
      return false;
    });
    await publish(2, MARK);
    expect(taken).toBe(true);
    expect(line('v1')).toMatchObject({ state: 'pending', attempts: 4 });
    expect(line('v2')).toBeUndefined();
  });
  it('and that send fails: the next runs carry it and send it', async () => {
    await during({ status: 'failed', notReadOnly: true, error: 'x' });
    expect(line('v1')).toMatchObject({ state: 'backoff', attempts: 2 });
    await tick(7200); await tick(7201); await tick(9000);
    expect(h.sent).toHaveLength(2);
    expect(line('v2')).toMatchObject({ state: 'sent', attempts: 3 });
  });
  it.each([[false], [true]])('push %s, at every point of the publish: each runner once, and nobody is lost', async (push) => {
    let carried = 0;
    for (let k = 0; k < 400; k += 1) {
      w.tables.weekly_plan_versions.length = 0; w.tables.plan_push_status.length = 0; h.sent = [];
      vi.setSystemTime(NOW);
      version(1, { state: 'published', published_at: at(-3600), publish_opts: { notify: true, push: true } });
      status('a', 'backoff', { retry_at: at(-1), ...DOWN }); status('b', 'pending', { attempts: 0, retry_at: at(-1) });
      const run = publish(2, MARK, { push });
      for (let i = 0; i < k; i++) await Promise.resolve();
      const clock = runScheduledPlanPublishes(db(), NOW);
      await Promise.all([run, clock]);
      if (line('v2')) carried++;
      for (const s of [60, 120, 180]) await tick(s);
      expect([k, sentTo()]).toEqual([k, ['a', 'b']]);
      expect([k, h.sent.find((x) => x.id === 'a')!.beside]).toEqual([k, false]);
    }
    expect(carried).toBeGreaterThan(0);
  });
});

describe('a line whose turn has not come, and the publish did not close it first', () => {
  const READ = 'athlete_id, state, attempts, retry_at, error_code, error'; // carryRetries
  const onceSent = async () => {
    for (const s of [60, 120, 700]) await tick(s);
    expect(sentTo()).toEqual(['a']);
    expect(line('v2')).toMatchObject({ state: 'sent' });
  };
  it.each([[false], [true]])('push %s: the clock puts it back between the closing and the read: it is carried, and stays', async (push) => {
    status('a', 'pending', { attempts: 1 });
    let back = false;
    const mend = fail((q) => {
      if (!back && q.table === 'plan_push_status' && q.op === 'select' && q.arg === READ) { back = true; Object.assign(line('v1')!, { attempts: 0, retry_at: at(0) }); }
      return false;
    });
    await publish(2, MARK, { push });
    mend();
    expect(back).toBe(true);
    expect(line('v2')).toMatchObject({ state: 'pending', attempts: 0 });
    await onceSent();
  });
  it.each([[false], [true]])('push %s: the closing fails once: the same', async (push) => {
    status('a', 'pending', { attempts: 0 });
    let failed = 0;
    const mend = fail((q) => q.table === 'plan_push_status' && q.op === 'update' && !failed++);
    await publish(2, MARK, { push });
    mend();
    expect(failed).toBeGreaterThan(0);
    expect(line('v2')).toMatchObject({ state: 'pending', attempts: 0 });
    await onceSent();
  });
  it.each([[false], [true]])('push %s: the clock itself carried it to the new version by then: it stays', async (push) => {
    status('a', 'pending', { attempts: 1 });
    let moved = false;
    const mend = fail((q) => {
      if (!moved && q.table === 'plan_push_status' && q.op === 'select' && q.arg === READ) {
        moved = true; Object.assign(line('v1')!, { state: 'skipped', error_code: 'stale_version', retry_at: null });
        status('a', 'pending', { attempts: 0, retry_at: at(0), updated_at: new Date().toISOString() }, 'v2');
      }
      return false;
    });
    await publish(2, MARK, { push });
    mend();
    expect(moved).toBe(true);
    await onceSent();
  });
  it('a line that a stopped try left for somebody it does not go to now is dropped, as before', async () => {
    status('b', 'pending', { attempts: 0 }, 'v2');
    await publish(2, MARK);
    expect(line('v2', 'b')).toBeUndefined();
  });
  // 1500 publishes each, thirty cases of 50: all of it is computing, and as one case a busy machine ran it into the time limit.
  // The chance goes on from one case to the next, so these are the same 1500.
  const seeds = new Map([[false, 7], [true, 7]]);
  const PART = 50;
  const parts = [false, true].flatMap((push) => Array.from({ length: 1500 / PART }, (_, i) => [push, i * PART] as const));
  it.each(parts)('push %s, every query a little late by chance, from publish %i: each runner once, and nobody is lost', async (push, first) => {
    const rnd = (n: number) => { const next = (seeds.get(push)! * 48271) % 2147483647; seeds.set(push, next); return next % n; };
    const slow = () => (rnd(6) ? rnd(12) : rnd(160)); // mostly quick, now and then one that takes long
    for (let k = first; k < first + PART; k += 1) {
      w.tables.weekly_plan_versions.length = 0; w.tables.plan_push_status.length = 0; h.sent = [];
      vi.setSystemTime(NOW);
      version(1, { state: 'published', published_at: at(-3600), publish_opts: { notify: true, push: true } });
      status('a', 'backoff', { retry_at: at(-1), ...DOWN }); status('b', 'pending', { attempts: 0, retry_at: at(-1) });
      const from = w.client.from.bind(w.client);
      // The delay stands before the query, or between it and its answer.
      const late = (q: object): object => new Proxy(q, { get: (t, p) => {
        const f = t[p as never] as unknown;
        if (typeof f !== 'function') return f;
        if (p !== 'then') return (...a: unknown[]) => { const r = (f as (...x: unknown[]) => unknown).apply(t, a); return r && typeof r === 'object' ? late(r) : r; };
        return (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => (async () => {
          for (let i = slow(); i > 0; i--) await null;
          const v = await (t as PromiseLike<unknown>);
          for (let i = slow(); i > 0; i--) await null;
          return v;
        })().then(ok, no);
      } });
      w.client.from = ((t: string) => late(from(t))) as never;
      const after = async (n: number, f: () => Promise<unknown>) => { for (let i = n; i > 0; i--) await null; return f(); };
      const lead = rnd(2400) - 1200; // either of them begins first
      await Promise.all([after(-lead, () => publish(2, MARK, { push })), after(lead, () => runScheduledPlanPublishes(db(), NOW))]);
      w.client.from = from;
      for (const s of [60, 120, 180]) await tick(s);
      expect([k, sentTo()]).toEqual([k, ['a', 'b']]);
    }
  });
});

describe('the publish answers how many still wait', () => {
  it('who was carried and who had no turn yet; the answer has no such field when nobody waits', async () => {
    status('a', 'backoff', DOWN); status('b', 'pending', { attempts: 0 });
    expect(await publish(2, MARK)).toMatchObject({ pushed: 0, stillWaiting: 2 });
    w.tables.plan_push_status.length = 0;
    vi.setSystemTime(at(5));
    expect(await publish(3, {})).not.toHaveProperty('stillWaiting');
  });
  it('sent to now is in `pushed` only', async () => {
    status('a', 'backoff', DOWN); status('b', 'pending', { attempts: 0 });
    expect(await publish(2, MARK, { push: true })).toMatchObject({ pushed: 1, stillWaiting: 1 });
    expect(sentTo()).toEqual(['b']);
  });
});

describe('a real change that goes to watches, while a retry waits', () => {
  const NEW = 'חזרות';
  it.each([[false], [true]])('overwrite %s: the runner gets the new week once, when their time comes, and the coach is told', async (overwriteWatch) => {
    status('a', 'backoff', DOWN); status('b', 'sent', { retry_at: null });
    expect(await publish(2, OTHER, { push: true, overwriteWatch })).toMatchObject({ pushed: overwriteWatch ? 1 : 0, stillWaiting: 1 });
    expect(line('v2')).toMatchObject({ state: 'backoff', attempts: 3, retry_at: at(600), ...DOWN });
    expect(line('v1')).toMatchObject({ state: 'skipped', error_code: 'stale_version' });
    await tick(300);
    expect(sentTo()).toEqual(overwriteWatch ? ['b'] : []);
    await tick(601); await tick(1200);
    expect(h.sent.filter((s) => s.id === 'a')).toEqual([{ id: 'a', name: NEW, beside: false, notify: undefined }]);
  });
  it('a try that may have half arrived, for another reason than Garmin being down: never beside the first copy, also by a press', async () => {
    status('a', 'backoff', { error_code: 'rate_limited' });
    h.result = { status: 'failed', error: 'x' };
    await publish(2, OTHER, { push: true });
    await tick(601);
    expect(line('v2')).toMatchObject({ state: 'failed', attempts: 4 });
    await retryPush(db(), 'v2', ['a']);
    expect(h.sent).toMatchObject([{ name: NEW, beside: false }, { name: NEW, beside: false }]);
  });
  it('a retry of the same week goes as it did', async () => {
    status('a', 'backoff', { retry_at: at(-1) });
    await tick(0);
    expect(h.sent).toMatchObject([{ id: 'a', beside: true }]);
  });
  it.each([['left the club', { status: 'removed' }], ['is in no pack', { group_id: null }]])('a runner who %s: not counted, and gets nothing', async (_n, o) => {
    status('a', 'backoff', DOWN);
    Object.assign(w.tables.athletes.find((x) => x.id === 'a')!, o);
    expect(await publish(2, OTHER, { push: true })).not.toHaveProperty('stillWaiting');
    for (const s of [601, 602, 1200]) await tick(s);
    expect(h.sent).toEqual([]);
    expect(w.tables.plan_push_status.every((r) => r.state === 'skipped')).toBe(true);
  });
  it('one real change after another: the last week, once', async () => {
    status('a', 'backoff');
    await publish(2, OTHER, { push: true }); vi.setSystemTime(at(5)); await publish(3, { name: 'נפח' }, { push: true });
    await tick(601); await tick(1200);
    expect(h.sent).toMatchObject([{ id: 'a', name: 'נפח', beside: false }]);
  });
  it('one of the changes went without the watch: closed, as the coach was told then', async () => {
    status('a', 'backoff');
    await publish(2, OTHER); vi.setSystemTime(at(5)); await publish(3, { name: 'נפח' }, { push: true });
    await tick(601); await tick(602);
    expect(h.sent).toEqual([]);
  });
  it.each([['arrives', { status: 'success' }, 1], ['fails', { status: 'failed', notReadOnly: true, error: 'x' }, 2]])('the clock is sending the old week at that moment, and it %s', async (_n, result, times) => {
    let open = () => {};
    h.gate = new Promise((r) => { open = r; }); h.result = result;
    status('a', 'backoff', { attempts: 1, retry_at: at(-1) });
    const run = tick(0);
    while (!h.sent.length) await new Promise((r) => setTimeout(r, 1));
    await publish(2, OTHER, { push: true });
    expect(line('v2')).toBeUndefined();
    open(); await run; h.gate = null; h.result = { status: 'success' };
    for (const s of [7200, 7201, 9000]) await tick(s);
    expect(h.sent).toHaveLength(times);
    if (times === 2) expect(h.sent[1]).toMatchObject({ name: NEW, beside: false });
  });
  it.each([[false], [true]])('overwrite %s, the clock at every point of the publish: nobody is lost, and the new week comes once', async (overwriteWatch) => {
    for (let k = 0; k < 500; k += 1) {
      w.tables.weekly_plan_versions.length = 0; w.tables.plan_push_status.length = 0; h.sent = [];
      vi.setSystemTime(NOW);
      version(1, { state: 'published', published_at: at(-3600), publish_opts: { notify: true, push: true } });
      status('a', 'backoff', { retry_at: at(-1), ...DOWN });
      const run = publish(2, OTHER, { push: true, overwriteWatch });
      for (let i = 0; i < k; i++) await Promise.resolve();
      await Promise.all([run, runScheduledPlanPublishes(db(), NOW)]);
      for (const s of [60, 120, 180]) await tick(s);
      const mine = h.sent.filter((s) => s.id === 'a'), fresh = mine.filter((s) => s.name === NEW).length;
      // The old week only when the clock had it in its hands before the new one stood.
      expect([k, mine.length > 0, fresh <= 1, mine.length - fresh <= 1]).toEqual([k, true, true, true]);
      if (overwriteWatch) expect([k, mine.at(-1)!.name]).toEqual([k, NEW]);
    }
  });
});

describe('not only marks: as before', () => {
  it('a real change without the watch: the retry is closed, nothing is sent, and the coach is told, in the answer and in the list of the week', async () => {
    status('a', 'backoff', DOWN); status('b', 'pending', { attempts: 0 });
    const answer = await publish(2, { ...OTHER, ...MARK });
    expect(answer).toMatchObject({ pushed: 0, waitingNotSent: 2 });
    expect(answer).not.toHaveProperty('stillWaiting');
    expect(line('v1')).toMatchObject({ state: 'skipped', error_code: 'stale_version' });
    expect(line('v2')).toMatchObject({ state: 'failed', error_code: 'newer_version', error: null, retry_at: null, attempts: 3 });
    expect(await pushSummary(db(), 'v2')).toMatchObject({ failed: 2, backoff: 0, pending: 0 });
    for (const s of [601, 1200]) expect(await tick(s)).toEqual([]);
    expect(h.sent).toEqual([]);
  });
  it('the coach then sends again: the new week, and never beside what may have half arrived', async () => {
    status('a', 'backoff', { error_code: 'rate_limited' });
    await publish(2, OTHER);
    await retryPush(db(), 'v2', null);
    expect(h.sent).toEqual([{ id: 'a', name: 'חזרות', beside: false, notify: undefined }]);
  });
  it('nobody waited, or whoever did left the pack: the answer says nothing of it', async () => {
    status('a', 'sent', { retry_at: null });
    expect(await publish(2, OTHER)).not.toHaveProperty('waitingNotSent');
    status('b', 'backoff', {}, 'v2');
    w.tables.athletes.find((x) => x.id === 'b')!.group_id = null;
    vi.setSystemTime(at(5));
    expect(await publish(3, { name: 'נפח' })).not.toHaveProperty('waitingNotSent');
  });
  it('a real change in between, and back again: closed', async () => {
    status('a', 'backoff');
    await publish(2, OTHER); vi.setSystemTime(at(5)); await publish(3, {});
    await tick(601); await tick(602);
    expect(h.sent).toEqual([]);
  });
  it('a real change with nothing sent: who had no turn is listed as not sent', async () => {
    status('a', 'pending', { attempts: 0 });
    await publish(2, OTHER);
    expect(line('v2')).toMatchObject({ state: 'failed', error_code: 'newer_version' });
  });
  it('the same week recorded by another door, which sends by itself: closed', async () => {
    status('a', 'backoff');
    w.tables.weekly_plan_versions[0].state = 'superseded';
    version(2, { state: 'published', published_at: at(-5), source: { kind: 'academy' } }, MARK);
    expect(await tick(601)).toEqual(['planPushRetrySkippedStale 1']);
    expect(line('v2')).toBeUndefined();
  });
  it.each([['clockAt', false], ['takenAt', false], ['takenAt', true]])('still on its way: the hour is from when it was taken (%s, put back by the clock: %s), not from when they were due', async (key, putBack) => {
    if (putBack) w.tables.feature_enablements = [{ feature: 'publish_cut_giveback', scope_type: 'club', scope_id: '*', enabled: true }];
    status('a', 'backoff', { retry_at: at(-7200) });
    version(2, { state: 'published', source: { [key]: at(-60) } }, MARK);
    expect(await tick(0)).toEqual(['planPushRetryDeferred 1']);
    expect(line('v1')).toMatchObject({ state: 'backoff', attempts: 3 });
    if (key === 'clockAt') return; // a timed one goes back to its hour by itself (giveBackUnfinished)
    Object.assign(line('v1')!, { retry_at: at(3500) });
    // With the switch a person's is a draft again by then (giveBackHand), so the week before it stands, and its line goes on.
    expect(await tick(3600)).toEqual([putBack ? 'planPushRetry 1' : 'planPushRetrySkippedStale 1']);
    expect(w.tables.weekly_plan_versions.find((v) => v.id === 'v2')).toMatchObject({ state: putBack ? 'draft' : 'published' });
  });
  it('a week a person takes says when', async () => {
    const draft = version(2, { source: { rev: 'r1' } }, MARK);
    await publishVersion(db(), draft, defaultOpts({ notify: false, push: false }), 'coach', draftVersionOf(draft));
    expect(w.tables.weekly_plan_versions.find((v) => v.id === 'v2')).toMatchObject({ published_at: at(0), source: { rev: 'r1', takenAt: at(0) } });
  });
  it('a marks-only publish that was cut for good does not keep the line due for ever', async () => {
    status('a', 'backoff');
    version(2, { state: 'published' }, MARK);
    expect(await tick(601)).toEqual(['planPushRetryDeferred 1']);
    expect(line('v1')).toMatchObject({ state: 'backoff', attempts: 3 });
    expect(await tick(600 + 3700)).toEqual(['planPushRetrySkippedStale 1']);
  });
});
