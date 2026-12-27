import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { QUIET_HOLD_FEATURE } from '@/lib/notifications/quiet-hours';
import { setPushDryRun } from '@/lib/push-dry-run';
import { clearYouthCache } from '@/lib/youth/world';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * A pain report and "did not answer" held over a coach's quiet hours: what could not be read in the morning is asked again for
 * an hour, and is never taken for "no longer theirs". The real cron over one in-memory database; synthetic people only.
 */
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables)
  .map(([t, d]) => [t, Object.keys(d.columns)]));
type Q = { table: string; op: string; columns?: string };
let failing: (q: Q) => boolean = () => false;
/** A read that hangs never answers. */
let slow: (q: Q) => Promise<unknown> | null = () => null;
const hang = (q: (x: Q) => boolean) => { slow = (x) => (q(x) ? new Promise(() => {}) : null); };
let db: ReturnType<typeof createMemoryDb>;
let phones: string[] = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { GET: cron } = await import('@/app/api/cron/notifications/route');

const [RUNNER, COACH] = [uid(), uid()];
const DUE = '2026-12-24T05:00:00.000Z';
const person = (id: string, role: string) => ({
  id, name: role, coach_id: COACH_ID, status: 'active', approved: true, created_at: '2026-01-01T00:00:00Z', role, email: `${role}@example.test`,
  avatar_url: null, notification_prefs: null, is_youth: false, is_test_account: false, is_academy: false, extra_roles: [],
});
const held = () => db.tables.scheduled_notifications[0];
const at = async (time: string) => {
  vi.setSystemTime(new Date(time));
  expect((await cron(new Request('http://x', { headers: { authorization: 'Bearer cron-secret' } }) as never)).status).toBe(200);
};

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', 'cron-secret');
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(DUE) });
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  phones = []; setPushDryRun((d) => { phones.push(d.athleteId as string); return { ok: true }; });
  failing = () => false; slow = () => null; clearYouthCache();
  db = createMemoryDb({ schema: SCHEMA, fail: (q) => (failing(q) ? { code: '57014', message: 'timeout' } : null), wait: (q) => slow(q) });
  db.tables.athletes.push(person(RUNNER, 'runner'), person(COACH, 'coach'));
  db.tables.feature_enablements.push({ feature: 'feedback_pain', scope_type: 'club', scope_id: '*', enabled: true });
  db.tables.push_subscriptions.push({ id: uid(), athlete_id: COACH, endpoint: 'https://push.example.test/c', p256dh: 'k', auth: 'a', created_at: '2026-12-01T00:00:00Z' });
});
afterEach(() => { setPushDryRun(null); vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe.each(['pain_report', 'pain_no_checkin'])('%s held at night', (kind) => {
  beforeEach(() => {
    db.tables.scheduled_notifications.push({
      id: uid(), kind: 'quiet_deferred', status: 'scheduled', next_run_at: DUE, created_at: DUE, created_by: `quiet:${kind}`, title: 't', body: 'b', url: '/coach/pain/1',
      audience_type: 'athlete', audience_id: COACH, actor_athlete_id: RUNNER, recurrence: 'none',
    });
  });

  const READS: Array<[string, typeof failing]> = [
    ['the switch', (q) => q.table === 'feature_enablements'],
    ['the coaches', (q) => q.table === 'athletes' && q.columns === 'id, email, status'],
    ['whether the runner is of the academy, and who is an admin', (q) => q.table === 'athletes' && q.op === 'select'],
    ['the devices', (q) => q.table === 'push_subscriptions'],
  ];
  it.each(READS)('%s not read: the row waits, and goes out once', async (_n, broken) => {
    failing = broken;
    await at('2026-12-24T05:01:00Z');
    expect(phones).toEqual([]);
    expect(held()).toMatchObject({ status: 'scheduled', next_run_at: DUE });
    failing = () => false;
    await at('2026-12-24T05:02:00Z');
    await at('2026-12-24T05:03:00Z');
    expect(phones).toEqual([COACH]);
    expect(held().status).toBe('silent');
  }, 20_000);

  /** One run on a fake clock: how many seconds it took. */
  const timed = async (time: string) => {
    vi.useFakeTimers({ now: new Date(time) });
    let ended = 0;
    const done = cron(new Request('http://x', { headers: { authorization: 'Bearer cron-secret' } }) as never).then((r) => { ended = Date.now(); return r; });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ended, 'the run is still waiting after two minutes').toBeGreaterThan(0);
    expect((await done).status).toBe(200);
    return (ended - Date.parse(time)) / 1000;
  };

  it.each(READS)('%s hangs: the row is given back inside the minute, and goes out once', async (name, broken) => {
    hang(broken);
    // The switch is asked about first by the run itself, which has the database's own timeout: here only what is asked for this row hangs.
    if (name === 'the switch') slow = (q) => (q.table === 'feature_enablements' && held().status === 'silent' ? new Promise(() => {}) : null);
    expect(await timed('2026-12-24T05:01:00Z')).toBeLessThanOrEqual(10);
    expect(phones).toEqual([]);
    expect(held()).toMatchObject({ status: 'scheduled', next_run_at: DUE });
    slow = () => null;
    await timed('2026-12-24T05:04:00Z');
    await timed('2026-12-24T05:07:00Z');
    expect(phones).toEqual([COACH]);
  });

  it('hangs for more than an hour: let go', async () => {
    hang(READS[1][1]);
    await timed('2026-12-24T06:00:30Z');
    expect(held().status).toBe('silent');
    expect(phones).toEqual([]);
  });

  it('reads that answer late are not a second send: the run went on without them', async () => {
    slow = (q) => (q.table === 'push_subscriptions' ? new Promise((done) => setTimeout(done, 9_000)) : null);
    await timed('2026-12-24T05:01:00Z');
    expect(phones).toEqual([]);
    expect(held().status).toBe('scheduled');
  });

  it('slow but in time: sent as before', async () => {
    slow = (q) => (q.table === 'push_subscriptions' ? new Promise((done) => setTimeout(done, 5_000)) : null);
    await timed('2026-12-24T05:01:00Z');
    expect(phones).toEqual([COACH]);
    expect(held().status).toBe('silent');
  });

  it('a claim that took 29 seconds still leaves time to give it back', async () => {
    let claim = true;
    slow = (q) => {
      if (q.table === 'push_subscriptions') return new Promise(() => {});
      if (q.table !== 'scheduled_notifications' || q.op !== 'update' || !claim) return null;
      claim = false;
      return new Promise((done) => setTimeout(done, 29_000));
    };
    expect(await timed('2026-12-24T05:01:00Z')).toBeLessThan(55);
    expect(held().status).toBe('scheduled');
  });

  it('many rows that hang: those not reached in time are not claimed, and all of it ends inside the minute', async () => {
    for (let i = 0; i < 9; i++) db.tables.scheduled_notifications.push({ ...held(), id: uid() });
    hang(READS[3][1]);
    expect(await timed('2026-12-24T05:01:00Z')).toBeLessThan(55);
    expect(db.tables.scheduled_notifications.map((n) => n.status)).toEqual(Array(10).fill('scheduled'));
  });

  it('for more than an hour: let go', async () => {
    failing = READS[0][1];
    await at('2026-12-24T05:59:00Z');
    expect(held().status).toBe('scheduled');
    await at('2026-12-24T06:00:30Z');
    expect(held().status).toBe('silent');
    failing = () => false;
    await at('2026-12-24T06:02:00Z');
    expect(phones).toEqual([]);
  });

  it.each([
    ['who is no longer their coach', () => { db.tables.athletes[1].role = 'runner'; }],
    ['the switch turned off', () => { db.tables.feature_enablements[0].enabled = false; }],
  ])('read, and not to be sent (%s): finished at the first run, as before', async (_n, set) => {
    set();
    await at('2026-12-24T05:01:00Z');
    expect(held().status).toBe('silent');
    expect(phones).toEqual([]);
  });

  it('all read: sent once, at the first run', async () => {
    await at('2026-12-24T05:01:00Z');
    await at('2026-12-24T05:02:00Z');
    expect(phones).toEqual([COACH]);
  });
});

describe('a training reminder held at night', () => {
  beforeEach(() => {
    db.tables.feature_enablements.push({ feature: QUIET_HOLD_FEATURE, scope_type: 'club', scope_id: '*', enabled: true });
    db.tables.scheduled_notifications.push({
      id: uid(), kind: 'quiet_deferred', status: 'scheduled', next_run_at: DUE, created_at: DUE, created_by: 'quiet:training_before', title: 't', body: 'b', url: '/',
      audience_type: 'athlete', audience_id: COACH, actor_athlete_id: null, recurrence: 'none',
    });
    failing = (q) => q.table === 'push_subscriptions';
  });

  it('the devices not read for more than an hour: let go, so it does not come after the training', async () => {
    await at('2026-12-24T05:59:00Z');
    expect(held().status).toBe('scheduled');
    await at('2026-12-24T06:00:30Z');
    expect(held().status).toBe('silent');
    failing = () => false;
    await at('2026-12-24T06:02:00Z');
    expect(phones).toEqual([]);
  });

  it('read within the hour: sent, once', async () => {
    await at('2026-12-24T05:30:00Z');
    failing = () => false;
    await at('2026-12-24T05:31:00Z');
    await at('2026-12-24T05:32:00Z');
    expect(phones).toEqual([COACH]);
  });
});
