import { beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { createMemoryDb, uid } from './helpers/memory-db';

/** A cancelled run some joiners were not told of: the tick tells exactly them, once. */
const [HOST, A, B, WAIT, NO] = Array.from({ length: 5 }, uid);
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
let failTable: string | null = null;
let run = '';
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
type Result = { subscriptions: number; delivered: number | null; lost?: true; suppressed?: true };
const pushes: Array<{ athleteId: string; body: string; dedupKey?: string }> = [];
let answer: Result | null = null;
/** false: a person who turned these off, nothing is written for them. */
let writes = true;
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: { athleteId: string; kind: string; url: string; dedupKey?: string; copy: (l: 'he') => { title: string; body: string } }): Promise<Result> => {
    if (answer) return answer;
    pushes.push({ athleteId: o.athleteId, body: o.copy('he').body, dedupKey: o.dedupKey });
    if (writes) db.tables.scheduled_notifications.push({ id: uid(), kind: o.kind, url: o.url, audience_type: 'athlete', audience_id: o.athleteId, dedup_key: o.dedupKey, status: 'sent', created_at: new Date().toISOString() });
    return { subscriptions: 1, delivered: 1 };
  },
}));
const { clearYouthCache } = await import('@/lib/youth/world');
const { CANCEL_SEEN_MS, tellNow, tellRestOfCancelled } = await import('@/lib/runs/cancel-rest');
const { cancelRun } = await import('@/lib/runs/together-server');
const { tickLedger } = await import('@/lib/cron/tick-ledger');
const NOON = { date: '2026-12-24', minute: 12 * 60 };
let clock = 0;
const tick = (now = NOON) => tellRestOfCancelled(db.client as never, now, tickLedger(db.client as never, () => {}), Date.now() + clock);
const later = () => { clock += CANCEL_SEEN_MS + 1000; };
const flag = () => db.tables.feature_enablements.push({ feature: 'cancelled_run_tell_rest', scope_type: 'club', scope_id: '*', enabled: true });
const told = (athleteId: string) => db.tables.scheduled_notifications.push({ id: uid(), kind: 'meetup_cancelled', url: `/dashboard/run-together/${run}`, audience_type: 'athlete', audience_id: athleteId, status: 'sent', created_at: '2026-12-24T09:00:00Z' });

beforeEach(() => {
  clearYouthCache(); failTable = null; answer = null; writes = true; pushes.length = 0; clock = 0; run = uid();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA, unique: { scheduled_notifications: [['id']] }, fail: (q) => (q.table === failTable ? { code: '57014', message: 'timeout' } : null) });
  db.tables.scheduled_notifications ??= [];
  for (const id of [HOST, A, B, WAIT, NO]) db.tables.athletes.push({ id, name: 'Dana Test', status: 'active' });
  db.tables.run_meetups.push({ id: run, host_athlete_id: HOST, date: '2026-12-24', start_time: '18:00', location: 'x', status: 'cancelled', cancel_note: 'גשם' });
  for (const [athlete_id, status] of [[HOST, 'accepted'], [A, 'accepted'], [B, 'accepted'], [WAIT, 'waitlist'], [NO, 'declined']]) db.tables.run_meetup_requests.push({ id: uid(), meetup_id: run, athlete_id, status });
  told(A);
});

it('switch off: nobody, and nothing is written', async () => {
  await tick(); later(); await tick();
  expect(pushes).toEqual([]);
  expect(db.tables.scheduled_notifications).toHaveLength(1);
});

describe('on', () => {
  beforeEach(() => { flag(); });

  it('the first tick only notes it, a later one tells whoever was missed, and no other one does', async () => {
    expect(await tick()).toBe(0);
    expect(await tick()).toBe(0);
    later();
    expect(await tick()).toBe(2);
    expect(pushes.map((p) => p.athleteId).sort()).toEqual([B, WAIT].sort());
    expect(pushes[0].body).toBe('Dana: גשם');
    expect(await tick()).toBe(0);
    expect(pushes).toHaveLength(2);
  });

  it('two servers: each person once', async () => {
    await tick(); later();
    await Promise.all([tick(), tick()]);
    expect(pushes.map((p) => p.athleteId).sort()).toEqual([B, WAIT].sort());
  });

  it('nothing was written for whoever turned these off: they are still tried once only', async () => {
    writes = false;
    await tick(); later(); await tick(); await tick();
    expect(pushes).toHaveLength(2);
  });

  it('the host cancels again after it: nobody hears twice', async () => {
    db.tables.scheduled_notifications.length = 0;
    await tick(); later(); await tick();
    expect(pushes).toHaveLength(3);
    await cancelRun(db.client as never, run, HOST, 'גשם');
    expect(pushes).toHaveLength(3);
  });

  it('it surely did not arrive: the next tick tries again', async () => {
    await tick(); later();
    answer = { subscriptions: 1, delivered: 0, lost: true };
    expect(await tick()).toBe(0);
    answer = null;
    expect(await tick()).toBe(2);
  });

  it.each(['run_meetup_requests', 'scheduled_notifications', 'feature_enablements', 'athletes'])('%s not read: nobody is told now, the next tick tells', async (table) => {
    await tick(); later();
    failTable = table; clearYouthCache();
    await tick();
    expect(pushes).toEqual([]);
    failTable = null;
    expect(await tick()).toBe(2);
  });

  it('whoever was removed from the club is not told', async () => {
    db.tables.athletes.find((a) => a.id === B)!.status = 'removed';
    await tick(); later();
    expect(await tick()).toBe(1);
    expect(pushes.map((p) => p.athleteId)).toEqual([WAIT]);
  });

  it('suppressed because staff were not read: the next tick tells. Suppressed for good: never tried again', async () => {
    const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
    Object.assign(row(B), { is_youth: true, role: 'coach' }); // may hear from the host
    Object.assign(row(WAIT), { is_youth: true, role: 'runner' }); // may not
    clearYouthCache();
    await tick(); later();
    answer = { subscriptions: 0, delivered: 0, suppressed: true };
    expect(await tick()).toBe(0);
    answer = null;
    expect(await tick()).toBe(1);
    expect(pushes.map((p) => p.athleteId)).toEqual([B]);
  });

  it('a run that is on, or already started: nobody', async () => {
    await tick(); later();
    await tick({ date: '2026-12-24', minute: 18 * 60 });
    db.tables.run_meetups[0].status = 'open';
    await tick();
    expect(pushes).toEqual([]);
  });
});

it.each([
  ['22:30, tomorrow at 06:00', '2026-12-25', '06:00', 22 * 60 + 30, true],
  ['22:30, tomorrow at 08:00', '2026-12-25', '08:00', 22 * 60 + 30, false],
  ['03:00, today at 06:00', '2026-12-24', '06:00', 180, true],
  ['03:00, today at 18:00', '2026-12-24', '18:00', 180, false],
  ['23:00, tonight at 23:30', '2026-12-24', '23:30', 23 * 60, true],
  ['07:00, in three days', '2026-12-27', '06:00', 420, true],
])('at night: %s', (_n, date, startTime, minute, now) => {
  expect(tellNow({ date, startTime }, { date: '2026-12-24', minute })).toBe(now);
});
