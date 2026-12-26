// The scheduled Strava poll for members who have both Garmin and Strava (lib/strava/poll-both.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { BOTH_AUTH_RETRY_MS, BOTH_MIN_GAP_MS, BOTH_TURNS_PER_DAY, bothTurn, pickBoth, pollBothProviders } from '@/lib/strava/poll-both';

const h = vi.hoisted(() => ({
  db: null as any, calls: [] as any[], order: [] as string[], limitedFor: new Set<string>(), garminMs: 0, t: 0,
}));
const answer = async (req: Request) => {
  const b = await req.json();
  h.calls.push(b);
  h.order.push(`strava:${b.athleteId}`);
  const limited = h.limitedFor.has(b.athleteId);
  return new Response(JSON.stringify({ synced: limited ? 0 : 1, results: [{ athleteId: b.athleteId, ...(limited ? { rateLimited: true, error: '429' } : {}) }] }));
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/cron/auth', () => ({ cronAuthDenied: () => null }));
vi.mock('@/lib/cron/lock', () => ({ withCronLock: async (_n: string, _t: number, fn: () => Promise<unknown>) => ({ ran: true, value: await fn() }) }));
vi.mock('@/app/api/garmin/sync-activities/route', () => ({ runSyncRequest: async () => { h.order.push('garmin'); h.t += h.garminMs; return new Response('{"synced":0}'); } }));
vi.mock('@/app/api/strava/sync-activities/route', () => ({ runStravaSyncRequest: answer }));
vi.mock('@/lib/weekly-snapshots', () => ({ snapshotWeeklyKm: async () => ({}) }));
vi.mock('@/lib/strava/avatar-refresh', () => ({ refreshStaleStravaAvatars: async () => null }));
vi.mock('@/lib/strava/backfill-routes', () => ({ backfillStravaRoutes: async () => { h.order.push('routes'); return { targets: 0 }; } }));
vi.mock('@/lib/strava/backfill-laps', () => ({ backfillStravaLaps: async () => { h.order.push('laps'); return { attempted: 0 }; } }));
vi.mock('@/lib/garmin/history-schedule', () => ({ runScheduledHistoryBackfill: async () => null }));

const { GET } = await import('@/app/api/cron/sync/route');

const MIN = 60_000;
const T0 = Date.parse('2026-12-24T08:00:00Z'); // 10:00 in Israel: an even tick
const iso = (t: number) => new Date(t).toISOString();

function world({ on = true, both = ['b1', 'b2'], only = [] as string[], extra = {} as Record<string, object> } = {}) {
  h.db = createMemoryDb({ schema: {
    athletes: ['id', 'status', 'strava_auth', 'garmin_auth', 'strava_last_sync_at', 'strava_auth_failed_at'],
    feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled'],
  } });
  for (const id of both) h.db.tables.athletes.push({ id, status: 'active', strava_auth: 's', garmin_auth: 'g', ...extra[id] });
  for (const id of only) h.db.tables.athletes.push({ id, status: 'active', strava_auth: 's', garmin_auth: null });
  if (on) h.db.tables.feature_enablements.push({ feature: 'strava_poll_both', scope_type: 'club', scope_id: '*', enabled: true });
}
const tick = async (t: number) => {
  h.t = t;
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => h.t);
  try { return await (await GET(new Request('http://x/api/cron/sync'))).json(); } finally { spy.mockRestore(); }
};

beforeEach(() => { h.calls = []; h.order = []; h.limitedFor = new Set(); h.garminMs = 0; vi.spyOn(console, 'log').mockImplementation(() => {}); });

describe('in the tick', () => {
  it('switch off: nobody with both is asked, and their list is not read', async () => {
    world({ on: false });
    const body = await tick(T0);
    expect(h.calls).toEqual([]);
    expect(body.stravaBoth).toBeNull();
    expect(h.db.log.filter((q: any) => q.table === 'athletes')).toHaveLength(1); // the Strava-only read
  });

  it('switch unreadable: off', async () => {
    world();
    const failing = { from: (t: string) => { if (t === 'feature_enablements') throw new Error('down'); return h.db.client.from(t); } };
    expect(await pollBothProviders(failing as never, answer, T0)).toBeNull();
    expect(h.calls).toEqual([]);
  });

  it('on: the Strava-only members first, then Garmin, then ONE member with both', async () => {
    world({ only: ['s1', 's2', 's3'] });
    const body = await tick(T0);
    expect(h.order.filter((o) => o.startsWith('strava:s'))).toHaveLength(2);
    expect(h.order.slice(0, 2).every((o) => o.startsWith('strava:s'))).toBe(true);
    expect(h.order[2]).toBe('garmin');
    expect(h.order[3]).toMatch(/^strava:b/);
    expect(h.calls.filter((c) => c.athleteId.startsWith('b'))).toEqual([expect.objectContaining({ recentOnly: true, secondSource: true })]);
    expect(body.stravaBoth).toMatchObject({ candidates: 2, synced: 1 });
    expect(body.totalSynced).toBe(3);
  });

  it('every second tick only', async () => {
    world();
    await tick(T0 + 5 * MIN);
    expect(h.calls).toEqual([]);
    await tick(T0 + 10 * MIN);
    expect(h.calls).toHaveLength(1);
  });

  it('429 on a Strava-only member: the next one, the "both" pass and the Strava repairs all wait', async () => {
    world({ only: ['s1', 's2'] });
    h.limitedFor = new Set(['s1', 's2']);
    const body = await tick(T0);
    expect(h.calls).toHaveLength(1);
    expect(body.stravaPoll).toMatchObject({ polled: 1, rateLimited: true });
    expect(h.order).not.toContain('routes');
    expect(h.order).not.toContain('laps');
    expect(body.skipped).toEqual(['stravaRoutes', 'stravaLaps']);
    expect(h.order).toContain('garmin');
  });

  it('429 on a member with both: the Strava repairs wait', async () => {
    world();
    h.limitedFor = new Set(['b1', 'b2']);
    const body = await tick(T0);
    expect(body.stravaBoth).toMatchObject({ rateLimited: true });
    expect(h.order).not.toContain('laps');
  });

  it('no time left in the tick: not started', async () => {
    world();
    h.garminMs = 265_000;
    expect((await tick(T0)).stravaBoth).toBeNull();
    expect(h.calls).toEqual([]);
  });
});

describe('whose turn', () => {
  it('refused credential: one try a day; just synced: skipped; the turn goes to the next member', () => {
    const now = T0;
    const m = [
      { id: 'a', strava_auth_failed_at: iso(now - BOTH_AUTH_RETRY_MS + MIN) },
      { id: 'b', strava_last_sync_at: iso(now - BOTH_MIN_GAP_MS + MIN) },
      { id: 'c', strava_last_sync_at: iso(now - 5 * 3_600_000) },
    ];
    expect(pickBoth(m, 0, now)).toBe('c');
    expect(pickBoth([{ ...m[0], strava_auth_failed_at: iso(now - BOTH_AUTH_RETRY_MS - MIN) }, m[1], m[2]], 0, now)).toBe('a');
    expect(pickBoth([m[0], m[1]], 0, now)).toBeNull();
    expect(pickBoth([], 5, now)).toBeNull();
  });

  // 144 = one turn per ten minutes of a whole day: a plain clock count gives each member one fixed hour.
  it.each([1, 7, 12, 30, 108, 144])('%i members: everybody is asked in turn, nobody only at night', (n) => {
    const members = Array.from({ length: n }, (_, i) => ({ id: `m${String(i).padStart(3, '0')}` }));
    const asked = new Map<string, number>();
    let requests = 0;
    const days = 4;
    for (let t = Date.parse('2026-12-20T00:00:00Z'); t < Date.parse('2026-12-24T00:00:00Z'); t += 5 * MIN) {
      const turn = bothTurn(t + 20_000); // the platform starts a tick some seconds late
      if (turn === null) continue;
      requests++;
      const id = pickBoth(members, turn, t)!;
      asked.set(id, (asked.get(id) ?? 0) + 1);
    }
    expect(requests).toBe(days * BOTH_TURNS_PER_DAY);
    expect(asked.size).toBe(n);
    expect(Math.max(...asked.values()) - Math.min(...asked.values())).toBeLessThanOrEqual(1);
  });

  it('a member who fails every time without a mark holds nobody up', () => {
    const members = [{ id: 'bad' }, { id: 'ok' }];
    const first = bothTurn(T0)!;
    expect(new Set([pickBoth(members, first, T0), pickBoth(members, first + 1, T0)])).toEqual(new Set(['bad', 'ok']));
  });
});
