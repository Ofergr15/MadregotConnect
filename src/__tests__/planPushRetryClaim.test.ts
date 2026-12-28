// The retry of a club week's send: a runner is claimed in plan_push_status before the send, so two
// lists running at once send each of them once; a claim nobody finished frees itself; and a runner
// who left the packs has no open line that asks to be sent again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOW, WEEK, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
const h = vi.hoisted(() => ({ sent: [] as string[], result: { status: 'success' } as Record<string, unknown>, wait: 0, during: null as null | (() => void), said: [] as string[], cut: false }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/garmin/push-week', () => ({
  pushWeekToAthlete: async (o: { athlete: { id: string }; mayTell?: () => Promise<boolean> }) => { h.sent.push(o.athlete.id); h.during?.(); if (await o.mayTell?.()) h.said.push(o.athlete.id); if (h.cut) await new Promise(() => {}); await new Promise((r) => setTimeout(r, h.wait)); return h.result; },
}));

const { retryPush, runScheduledPlanPublishes } = await import('@/lib/plan-builder/server');
const RUNNERS = ['a', 'b', 'c', 'd', 'e'];
const at = (sec: number) => new Date(NOW.getTime() + sec * 1000).toISOString();
const row = (id: string) => w.tables.plan_push_status.find((r) => r.athlete_id === id)!;
const status = (id: string, state: string, o: object = {}) => w.tables.plan_push_status.push({ athlete_id: id, version_id: 'v', state, error_code: null, error: null, attempts: 1, retry_at: null, updated_at: at(-3600), ...o });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); h.sent = []; h.said = []; h.cut = false; h.wait = 0; h.during = null; h.result = { status: 'success' };
  for (const id of RUNNERS) w.runner(id);
  const plan_id = w.plan(null, [4], 'x');
  w.tables.weekly_plan_versions.push({ id: 'v', plan_id, state: 'published', week_start: WEEK, athlete_id: null, version: 1, body: { workouts: [w.workout(4, 'x')] }, created_at: at(-7200), published_at: at(-7200) });
});
afterEach(() => vi.useRealTimers());
const db = () => w.client as never;

describe('two retries at once', () => {
  it('send each runner once: the button pressed twice', async () => {
    RUNNERS.forEach((id) => status(id, 'failed')); h.wait = 5;
    await Promise.all([retryPush(db(), 'v', null), retryPush(db(), 'v', null)]);
    expect([...h.sent].sort()).toEqual(RUNNERS);
    expect(RUNNERS.map((id) => [row(id).state, row(id).attempts])).toEqual(RUNNERS.map(() => ['sent', 2]));
  });

  it('the button and the clock', async () => {
    RUNNERS.forEach((id) => status(id, 'backoff', { retry_at: at(-1) })); h.wait = 5;
    await Promise.all([runScheduledPlanPublishes(db(), NOW), retryPush(db(), 'v', RUNNERS)]);
    expect([...h.sent].sort()).toEqual(RUNNERS);
  });

  it('runners with no line yet are claimed too', async () => {
    h.wait = 5;
    await Promise.all([retryPush(db(), 'v', RUNNERS), retryPush(db(), 'v', RUNNERS)]);
    expect([...h.sent].sort()).toEqual(RUNNERS);
  });

  it('one after the other, on purpose, still sends again', async () => {
    status('a', 'sent');
    await retryPush(db(), 'v', ['a']);
    await retryPush(db(), 'v', ['a']);
    expect(h.sent).toEqual(['a', 'a']);
  });
});

describe('a send that was cut right after its message', () => {
  const cutOnce = async () => {
    status('a', 'failed'); h.cut = true;
    void retryPush(db(), 'v', ['a']);
    await vi.waitFor(() => expect(h.said).toEqual(['a']));
    h.cut = false;
    vi.setSystemTime(NOW.getTime() + 7 * 60_000);
  };
  it('is sent again by the clock, and its message is not', async () => {
    await cutOnce();
    await runScheduledPlanPublishes(db(), new Date());
    expect([h.sent, h.said, row('a').state]).toEqual([['a', 'a'], ['a'], 'sent']);
  });
  it('a person who presses again says it again, as before', async () => {
    await cutOnce();
    await retryPush(db(), 'v', ['a']);
    expect(h.said).toEqual(['a', 'a']);
  });
  it('one that failed before its message says it when it arrives', async () => {
    status('a', 'backoff', { retry_at: at(-1) });
    await runScheduledPlanPublishes(db(), NOW);
    expect(h.said).toEqual(['a']);
  });
});

describe('a claim', () => {
  it('is written before the send, with the time it ends', async () => {
    status('a', 'failed'); h.wait = 5;
    const run = retryPush(db(), 'v', ['a']);
    while (!h.sent.length) await new Promise((r) => setTimeout(r, 1));
    expect(row('a')).toMatchObject({ state: 'pending', attempts: 2 });
    expect(Date.parse(String(row('a').retry_at))).toBeGreaterThan(NOW.getTime());
    await run;
    expect(row('a')).toMatchObject({ state: 'sent', retry_at: null });
  });

  it('that nobody finished is sent by the clock once it ends, and not before', async () => {
    status('a', 'pending', { retry_at: at(60) });
    await runScheduledPlanPublishes(db(), NOW);
    expect(h.sent).toEqual([]);
    row('a').retry_at = at(-1);
    expect(await runScheduledPlanPublishes(db(), NOW)).toEqual(['planPushRetry 1']);
    expect(row('a')).toMatchObject({ state: 'sent', attempts: 2 });
  });
});

describe('a send that stopped because a read failed, with the watch untouched', () => {
  const unread = { status: 'failed', error: 'x', notReadOnly: true };

  it('is tried again by the clock, four sends in all, and is then the coach\'s to send', async () => {
    h.result = unread;
    await retryPush(db(), 'v', ['a']);
    expect(row('a')).toMatchObject({ state: 'backoff', error_code: 'not_read', attempts: 1 });
    for (let i = 0; i < 6; i++) { if (row('a').retry_at) row('a').retry_at = at(-1); await runScheduledPlanPublishes(db(), NOW); }
    expect(h.sent).toHaveLength(4);
    expect(row('a')).toMatchObject({ state: 'failed', error_code: 'not_read', attempts: 4, retry_at: null });
  });

  it('is sent once more and no further when the read works again', async () => {
    h.result = unread;
    await retryPush(db(), 'v', ['a']);
    h.result = { status: 'success' };
    for (let i = 0; i < 3; i++) { if (row('a').retry_at) row('a').retry_at = at(-1); await runScheduledPlanPublishes(db(), NOW); }
    expect(h.sent).toHaveLength(2);
    expect(row('a')).toMatchObject({ state: 'sent', retry_at: null });
  });

  it('a failure after something was written is not tried again by itself', async () => {
    h.result = { status: 'failed', error: 'x' };
    await retryPush(db(), 'v', ['a']);
    expect(row('a')).toMatchObject({ state: 'failed', retry_at: null });
  });
});

describe('a new week published while the clock sends the old one again', () => {
  const publish = () => {
    const old = w.tables.weekly_plan_versions.find((x) => x.id === 'v')!;
    old.state = 'superseded';
    if (!w.tables.weekly_plan_versions.some((x) => x.id === 'v2')) w.tables.weekly_plan_versions.push({ ...old, id: 'v2', version: 2, state: 'published' });
  };
  beforeEach(() => RUNNERS.forEach((id) => status(id, 'backoff', { retry_at: at(-1) })));

  it('whoever is left in the list does not get the old week, and is not due again', async () => {
    h.during = publish; h.wait = 5;
    await runScheduledPlanPublishes(db(), NOW);
    // Three at a time: the last two come after the new week.
    expect(h.sent).toContain('a');
    for (const id of ['d', 'e']) {
      expect(h.sent).not.toContain(id);
      expect(row(id)).toMatchObject({ state: 'skipped', error_code: 'stale_version', retry_at: null });
    }
    for (const id of RUNNERS) expect(row(id).state).toBe(h.sent.includes(id) ? 'sent' : 'skipped');
  });

  it('whether it is still the published week not read: nothing is sent, and it is tried again', async () => {
    const from = w.client.from.bind(w.client);
    w.client.from = ((t: string) => {
      const q = from(t) as never as Record<string, unknown>;
      const select = (q.select as (...a: unknown[]) => unknown).bind(q);
      q.select = (c: string, ...rest: unknown[]) => {
        const r = select(c, ...rest) as object;
        return t === 'weekly_plan_versions' && c === 'id'
          ? Object.assign(r, { then: (ok: (x: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) }) : r;
      };
      return q;
    }) as never;
    await runScheduledPlanPublishes(db(), NOW);
    expect(h.sent).toEqual([]);
    expect(row('a')).toMatchObject({ state: 'backoff', error_code: 'not_read', attempts: 2 });
  });

  it("a coach's own \"send again\" is not stopped by it, as before", async () => {
    publish();
    await retryPush(db(), 'v', ['a']);
    expect(h.sent).toEqual(['a']);
  });
});

describe('a runner who left packs 1-3', () => {
  it.each(['backoff', 'failed', 'reconnect'])('has the %s line closed, and is not sent the week', async (state) => {
    status('a', state, { retry_at: at(-1) });
    w.tables.athletes.find((a) => a.id === 'a')!.group_id = null;
    await retryPush(db(), 'v', null);
    expect(row('a')).toMatchObject({ state: 'skipped', error_code: 'not-in-pace-group', retry_at: null });
    expect(h.sent).toEqual([]);
  });

  it('a line that says sent stays', async () => {
    status('a', 'sent'); status('b', 'failed');
    w.tables.athletes.find((a) => a.id === 'a')!.group_id = null;
    await retryPush(db(), 'v', null);
    expect(row('a').state).toBe('sent');
  });
});
