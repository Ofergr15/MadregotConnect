// Route-level contract for GET /api/me/data-sources as the native app calls it (n0112: SourcesSummary — the feed
// nudge, the week card and the profile row all read this one snapshot). The real handler and the real
// lib/data-sources/server.ts against an in-memory DB; only the session is stubbed. FIXTURE rows only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { expectIosContract } from './helpers/ios-contract';
import { HISTORY_CURSOR_KEY } from '@/lib/garmin/history-schedule';
import { STRENGTH_TYPE } from '@/lib/activities/kinds';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const ATHLETE_COLUMNS = [
  'id', 'garmin_auth', 'strava_auth', 'data_source',
  'garmin_last_sync_at', 'garmin_auth_failed_at', 'strava_last_sync_at', 'strava_auth_failed_at',
  'garmin_connected_at', 'garmin_connected_via', 'strava_connected_at',
];
const SCHEMA = {
  athletes: ATHLETE_COLUMNS,
  athlete_activities: ['id', 'athlete_id', 'activity_name', 'start_time', 'distance', 'duration', 'source', 'activity_type'],
  app_settings: ['key', 'value'],
};
let db = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

let caller: { athleteId: string } | null = { athleteId: ME };
vi.mock('@/lib/auth-session', async (orig) => ({
  ...(await orig<object>()),
  requireAthlete: async () => (caller ? { ok: true, user: caller } : { ok: false, status: 401, error: 'Missing bearer token' }),
}));

const get = async (url = 'http://x/api/me/data-sources') => {
  const { GET } = await import('@/app/api/me/data-sources/route');
  const res = await GET(new Request(url, { headers: { authorization: 'Bearer t' } }));
  return { status: res.status, body: await res.json() };
};

const recent = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const seedAthlete = (id: string, extra: Record<string, unknown> = {}) => {
  db.tables.athletes.push({
    id, garmin_auth: null, strava_auth: null, data_source: null,
    garmin_last_sync_at: null, garmin_auth_failed_at: null, strava_last_sync_at: null, strava_auth_failed_at: null,
    garmin_connected_at: null, garmin_connected_via: null, strava_connected_at: null, ...extra,
  });
};
const seedRun = (athleteId: string, id: string, startTime: string, extra: Record<string, unknown> = {}) => {
  db.tables.athlete_activities.push({
    id, athlete_id: athleteId, activity_name: `ריצה ${id}`, start_time: startTime, distance: 10_000, duration: 3_000,
    source: 'garmin', activity_type: 'running', ...extra,
  });
};

beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA });
  caller = { athleteId: ME };
});

describe('GET /api/me/data-sources — native contract', () => {
  it('401 without a member session', async () => {
    caller = null;
    expect((await get()).status).toBe(401);
  });

  it('404 when the athlete row is gone', async () => {
    expect((await get()).status).toBe(404);
  });

  it('nothing connected: both states not_connected (the app\'s hasAny = false), empty runs, history none', async () => {
    seedAthlete(ME);
    const r = await get();
    expect(r.status).toBe(200);
    expectIosContract('me.data-sources', r.body);
    expect(r.body).toEqual({
      garmin: { state: 'not_connected', lastSyncAt: null, nextSyncAt: null, connectedAt: null, connectedVia: null, needsReauth: false, reauthSince: null, reauthReason: null },
      strava: { state: 'not_connected', lastSyncAt: null, nextSyncAt: null, connectedAt: null, connectedVia: null, needsReauth: false, reauthSince: null, reauthReason: null },
      primary: null,
      lastRunAt: null,
      recentRuns: [],
      history: { state: 'none', imported: 0, reachedMonth: null },
    });
  });

  it('both connected: the 3 newest runs (strength skipped), lastRunAt, history progress, no credential in the body', async () => {
    const gSync = recent(1);
    seedAthlete(ME, {
      garmin_auth: 'ENC-GARMIN-BLOB', strava_auth: 'ENC-STRAVA-BLOB', data_source: 'garmin',
      garmin_last_sync_at: gSync, strava_last_sync_at: recent(2),
      garmin_connected_at: recent(48), garmin_connected_via: 'sso', strava_connected_at: recent(72),
    });
    seedRun(ME, 'a1', recent(30));
    seedRun(ME, 'a2', recent(5), { source: 'strava', distance: null, duration: null, activity_name: null });
    seedRun(ME, 'a3', recent(50));
    seedRun(ME, 'a4', recent(80));
    seedRun(ME, 's1', recent(3), { activity_type: STRENGTH_TYPE });
    seedRun(OTHER, 'o1', recent(1));
    db.tables.app_settings.push({ key: HISTORY_CURSOR_KEY, value: JSON.stringify({ [ME]: { page: 4, imported: 120, oldest: '2025-03-14T06:00:00Z' } }) });

    const r = await get(`http://x/api/me/data-sources?athleteId=${OTHER}`);
    expect(r.status).toBe(200);
    expectIosContract('me.data-sources', r.body);
    expect(r.body.garmin).toMatchObject({ state: 'connected', lastSyncAt: gSync, connectedVia: 'sso' });
    expect(typeof r.body.garmin.nextSyncAt).toBe('string');
    expect(r.body.strava).toMatchObject({ state: 'connected', nextSyncAt: null, connectedVia: 'oauth' });
    expect(r.body.primary).toBe('garmin');
    expect(r.body.recentRuns.map((x: { id: string }) => x.id)).toEqual(['a2', 'a1', 'a3']);
    expect(r.body.recentRuns[0]).toEqual({ id: 'a2', name: null, startTime: r.body.lastRunAt, distanceM: null, durationS: null, source: 'strava' });
    expect(r.body.history).toEqual({ state: 'importing', imported: 120, reachedMonth: '2025-03' });
    const raw = JSON.stringify(r.body);
    expect(raw).not.toContain('ENC-');
    expect(raw).not.toContain('o1');
  });

  it('the runs were not read: an error, and not "no runs yet"; after something that was done, the answer says so and stands', async () => {
    db = createMemoryDb({ schema: SCHEMA, fail: (q) => (q.table === 'athlete_activities' ? { code: '57014', message: 'timeout' } : null) });
    seedAthlete(ME, { garmin_auth: 'G', garmin_last_sync_at: recent(1) });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await get();
    expect(r).toEqual({ status: 500, body: { error: 'failed to load' } });
    const { loadDataSourcesStatus } = await import('@/lib/data-sources/server');
    expect(await loadDataSourcesStatus(db.client, ME, { done: true })).toMatchObject({ garmin: { state: 'connected' }, recentRuns: [], runsUnread: true });
    vi.restoreAllMocks();
  });

  it('the disconnect sheet: runs or workouts that were not read are an error, never "0 runs"; the disconnecting itself goes on', async () => {
    let broken = '';
    db = createMemoryDb({ schema: { ...SCHEMA, workout_deliveries: ['id', 'athlete_id', 'status', 'workout_date'] }, fail: (q) => (q.table === broken ? { code: '57014', message: 'timeout' } : null) });
    seedAthlete(ME, { strava_auth: null, garmin_auth: null }); seedRun(ME, 'a1', recent(5));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { GET, POST } = await import('@/app/api/me/data-sources/disconnect/route');
    const ask = async () => { const r = await GET(new Request('http://x')); return [r.status, await r.json()]; };
    expect(await ask()).toEqual([200, { runsKept: 1, workoutsOnWatch: 0 }]);
    for (broken of ['athlete_activities', 'workout_deliveries']) expect(await ask()).toEqual([500, { error: 'failed to load', code: 'read_failed' }]);
    const done = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ provider: 'garmin' }) }));
    expect(done.status).toBe(200);
    const body = await done.json();
    expect(body.ok).toBe(true); expect(body).not.toHaveProperty('runsKept');
    vi.restoreAllMocks();
  });

  it('a failed Garmin credential reads needs_reauth; Strava-only keeps history none and primary strava', async () => {
    seedAthlete(ME, {
      garmin_auth: 'G', garmin_last_sync_at: recent(100), garmin_auth_failed_at: recent(1),
      strava_auth: 'S', strava_last_sync_at: recent(1), data_source: 'strava',
    });
    const r = await get();
    expectIosContract('me.data-sources', r.body);
    expect(r.body.garmin.state).toBe('needs_reauth');
    // Q-192: the flag spelled out, with the streak's start; Strava (working) is not flagged.
    expect(r.body.garmin.needsReauth).toBe(true);
    expect(r.body.garmin.reauthSince).toBe(db.tables.athletes[0].garmin_auth_failed_at);
    expect(r.body.strava.needsReauth).toBe(false);
    expect(r.body.primary).toBe('strava');

    db = createMemoryDb({ schema: SCHEMA });
    seedAthlete(ME, { strava_auth: 'S', strava_last_sync_at: recent(1) });
    db.tables.app_settings.push({ key: HISTORY_CURSOR_KEY, value: JSON.stringify({ [ME]: { page: null, imported: 9, oldest: '2024-01-01' } }) });
    const s = await get();
    expectIosContract('me.data-sources', s.body);
    expect(s.body.garmin.state).toBe('not_connected');
    expect(s.body.primary).toBe('strava');
    expect(s.body.history).toEqual({ state: 'none', imported: 0, reachedMonth: null });
  });

  it('before migration 192 (no connected_at columns) the shape still holds, with null connectedAt', async () => {
    db = createMemoryDb({ schema: { ...SCHEMA, athletes: ATHLETE_COLUMNS.filter((c) => !c.includes('connected_')) } });
    db.tables.athletes.push({ id: ME, garmin_auth: 'G', strava_auth: null, data_source: null, garmin_last_sync_at: recent(1) });
    const r = await get();
    expect(r.status).toBe(200);
    expectIosContract('me.data-sources', r.body);
    expect(r.body.garmin).toMatchObject({ state: 'connected', connectedAt: null, connectedVia: null });
  });
});
