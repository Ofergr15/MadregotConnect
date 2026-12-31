import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * "סנכרון עכשיו" right after a connect. The connect starts a sync of its own, whose stamp used to be read as a
 * press: a member who had only just connected was told to wait. The first press goes through; the next ones do not.
 */
const h = vi.hoisted(() => ({ db: null as unknown, id: '', garmin: vi.fn(), strava: vi.fn() }));

vi.mock('@/lib/auth-session', () => ({ requireAthlete: async () => ({ ok: true, user: { athleteId: h.id } }), authError: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db }));
vi.mock('@/app/api/garmin/sync-activities/route', () => ({ runSyncRequest: h.garmin }));
vi.mock('@/app/api/strava/sync-activities/route', () => ({ runStravaSyncRequest: h.strava }));

const NOW = Date.parse('2026-12-31T08:00:00Z');
const iso = (secondsAgo: number) => new Date(NOW - secondsAgo * 1000).toISOString();

let leases: Map<string, number>;
let leaseTable: 'ok' | 'missing' | 'throws';
let row: Record<string, unknown>;
let n = 0;

function member(fields: Record<string, unknown>) {
  const d = createMemoryDb({
    schema: {
      athletes: ['id', 'garmin_auth', 'strava_auth', 'data_source', 'garmin_last_sync_at', 'garmin_auth_failed_at', 'strava_last_sync_at',
        'strava_auth_failed_at', 'garmin_connected_at', 'garmin_connected_via', 'strava_connected_at'],
    },
  });
  row = { id: h.id, ...fields };
  d.tables.athletes.push(row);
  const rpc = async (_fn: string, a: { p_name: string; p_ttl_seconds: number }) => {
    if (leaseTable === 'throws') throw new Error('down');
    if (leaseTable === 'missing') return { data: null, error: { code: '42883' } };
    if ((leases.get(a.p_name) ?? 0) > Date.now()) return { data: false, error: null };
    leases.set(a.p_name, Date.now() + a.p_ttl_seconds * 1000);
    return { data: true, error: null };
  };
  h.db = { from: d.client.from.bind(d.client), rpc };
}

/** A server instance with nothing in its memory. */
async function instance() {
  vi.resetModules();
  const { POST } = await import('@/app/api/me/data-sources/sync/route');
  return () => POST(new Request('https://x/api/me/data-sources/sync', { method: 'POST' }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  h.id = `runner-${n++}`;
  leases = new Map();
  leaseTable = 'ok';
  // The provider answered, with no runs: the stamp is written all the same.
  h.garmin.mockReset().mockImplementation(async () => { row.garmin_last_sync_at = new Date().toISOString(); return Response.json({ synced: 0, results: [] }); });
  h.strava.mockReset().mockImplementation(async () => { row.strava_last_sync_at = new Date().toISOString(); return Response.json({ synced: 0, results: [] }); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('sync now, first press after connecting', () => {
  it.each([
    ['Garmin, its own sync just stamped', { garmin_auth: 'x', garmin_connected_at: iso(20), garmin_last_sync_at: iso(5) }],
    ['Garmin, its own sync was slow', { garmin_auth: 'x', garmin_connected_at: iso(100), garmin_last_sync_at: iso(25) }],
    ['Strava', { strava_auth: 'x', strava_connected_at: iso(8), strava_last_sync_at: iso(3) }],
    ['Garmin, beside a Strava that was just polled', { garmin_auth: 'x', garmin_connected_at: iso(10), strava_auth: 'y', strava_connected_at: iso(9e6), strava_last_sync_at: iso(4) }],
  ])('%s: goes through', async (_name, fields) => {
    member(fields);
    const press = await instance();
    expect((await press()).status).toBe(200);
    expect(h.garmin).toHaveBeenCalledTimes('garmin_auth' in fields ? 1 : 0);
    expect(h.strava).toHaveBeenCalledTimes('strava_auth' in fields ? 1 : 0);
  });

  it('a press from before the connect does not hold it back', async () => {
    member({ strava_auth: 'y', strava_connected_at: iso(9e6), strava_last_sync_at: iso(9e5) });
    const press = await instance();
    expect((await press()).status).toBe(200);
    vi.setSystemTime(NOW + 20_000);
    Object.assign(row, { garmin_auth: 'x', garmin_connected_at: new Date().toISOString() });
    vi.setSystemTime(NOW + 30_000);
    expect((await press()).status).toBe(200);
    expect((await press()).status).toBe(429);
  });
});

describe('sync now, repeated presses', () => {
  const JUST = { garmin_auth: 'x', garmin_connected_at: iso(20), garmin_last_sync_at: iso(5) };

  it('right after a connect: one a minute', async () => {
    member(JUST);
    const press = await instance();
    expect((await press()).status).toBe(200);
    vi.setSystemTime(NOW + 10_000);
    const second = await press();
    expect(second.status).toBe(429);
    expect(second.headers.get('Retry-After')).toBe('50');
    expect(await second.json()).toEqual({ error: 'rate_limited', retryAfter: 50 });
    expect(h.garmin).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + 61_000);
    expect((await press()).status).toBe(200);
  });

  it('on another server instance too', async () => {
    member(JUST);
    expect((await (await instance())()).status).toBe(200);
    vi.setSystemTime(NOW + 10_000);
    const other = await (await instance())();
    expect(other.status).toBe(429);
    expect((await other.json()).retryAfter).toBeGreaterThan(0);
    expect(h.garmin).toHaveBeenCalledTimes(1);
  });

  it('two at the same moment: one sync', async () => {
    member(JUST);
    const [a, b] = [await instance(), await instance()];
    expect((await Promise.all([a(), a(), b()])).map((r) => r.status).sort()).toEqual([200, 429, 429]);
    expect(h.garmin).toHaveBeenCalledTimes(1);
  });

  it.each(['missing', 'throws'] as const)('lease table %s: the press works and this instance still limits', async (mode) => {
    leaseTable = mode;
    member(JUST);
    const press = await instance();
    expect((await press()).status).toBe(200);
    expect((await press()).status).toBe(429);
  });

  it('long after the connect a sync that just ran still counts, and so it does when the connect time is not known', async () => {
    member({ garmin_auth: 'x', garmin_connected_at: iso(9e5), garmin_last_sync_at: iso(30) });
    expect((await (await instance())()).status).toBe(429);
    member({ garmin_auth: 'x', garmin_last_sync_at: iso(30) });
    expect((await (await instance())()).status).toBe(429);
    // A source that is no longer connected excuses nothing.
    member({ garmin_auth: 'x', garmin_last_sync_at: iso(30), strava_auth: null, strava_connected_at: iso(10) });
    expect((await (await instance())()).status).toBe(429);
    expect(h.garmin).not.toHaveBeenCalled();
  });
});
