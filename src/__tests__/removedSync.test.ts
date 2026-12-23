// Strava and Garmin pull nothing for a removed member, even with a credential still on the row; and
// silent-session drops the device cookie only on proof. FIXTURE people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

const ME = '11111111-1111-4111-8111-111111111111';
const EMAIL = 'dana@example.test';
let db = createMemoryDb({ schema: {} });
let asked = 0;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db.client }));
vi.mock('@/lib/auth/synthetic-session', () => ({ createSyntheticSession: async () => ({ session: { access_token: 'a' }, user: { id: 'u' }, error: null }) }));
vi.mock('@/lib/encryption', async (orig) => ({ ...(await orig<object>()), decrypt: () => { asked++; throw new Error('credential read'); } }));

beforeEach(() => {
  asked = 0;
  db = createMemoryDb({ schema: {
    athletes: ['id', 'coach_id', 'name', 'email', 'role', 'status', 'created_at', 'data_source', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'avatar_url', 'active_shoe_id', 'gender', 'birth_date'],
    app_settings: ['key', 'value', 'updated_at'], athlete_activities: ['id', 'athlete_id', 'strava_activity_id', 'activity_name', 'start_time', 'source', 'laps', 'gps_points', 'has_polyline'],
  } });
  db.tables.athletes.push({ id: ME, coach_id: COACH_ID, name: 'Dana', email: EMAIL, role: 'runner', status: 'removed', created_at: '2026-01-01T00:00:00Z', data_source: 'strava', strava_athlete_id: 7, strava_auth: 's', garmin_auth: null, avatar_url: 'https://dgalywyr863hv.cloudfront.net/pictures/athletes/7/1/large.jpg' });
  db.tables.athlete_activities.push({ id: 'r1', athlete_id: ME, strava_activity_id: 5, activity_name: 'run', start_time: '2026-12-01T00:00:00Z', source: 'strava', laps: null, gps_points: null, has_polyline: null });
  vi.stubGlobal('fetch', async () => new Response(null, { status: 403 }));
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

const sync = async (body: object) => (await import('@/app/api/strava/sync-activities/route')).runStravaSyncRequest(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }));
describe('no pull for a removed row', () => {
  const PULLS: Array<[string, () => Promise<unknown>]> = [
    ['Strava, everybody', () => sync({})],
    ['Strava, one (webhook, poll, "sync now")', () => sync({ athleteId: ME })],
    ['profile photos', async () => (await import('@/lib/strava/avatar-refresh')).refreshStaleStravaAvatars(db.client)],
    ['routes backfill', async () => (await import('@/lib/strava/backfill-routes')).backfillStravaRoutes(db.client)],
    ['laps backfill', async () => (await import('@/lib/strava/backfill-laps')).backfillStravaLaps(db.client)],
  ];
  it.each(PULLS)('%s', async (_n, pull) => {
    await pull();
    expect(asked).toBe(0);
    for (const status of ['active', null]) { // a legacy row without a status is still pulled
      asked = 0; db.tables.athletes[0].status = status; db.tables.app_settings.length = 0;
      await Promise.resolve(pull()).catch(() => undefined);
      expect(asked).toBeGreaterThan(0);
    }
  });
});

describe('silent-session', () => {
  const go = async () => {
    vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32));
    const { signDeviceToken, DEVICE_COOKIE } = await import('@/lib/auth/device-token');
    const { POST } = await import('@/app/api/auth/silent-session/route');
    const r = await POST(new NextRequest('https://www.madregot.app/api/auth/silent-session', { method: 'POST', headers: { cookie: `${DEVICE_COOKIE}=${signDeviceToken(EMAIL)}` } }));
    const c = r.cookies.get(DEVICE_COOKIE);
    return { status: r.status, cookie: !c ? 'untouched' : c.value ? 'renewed' : 'deleted' };
  };
  it('a failed read keeps the cookie; the next try signs in', async () => {
    db.tables.athletes[0].status = 'active';
    const real = db.client;
    const q: object = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => void) => ok({ data: null, error: { code: '57014' } }) : () => q) });
    db = { ...db, client: { from: () => q } };
    expect(await go()).toEqual({ status: 503, cookie: 'untouched' });
    db = { ...db, client: real };
    expect(await go()).toEqual({ status: 200, cookie: 'renewed' });
  });
  it('removed, or no such row: the cookie goes', async () => {
    expect(await go()).toEqual({ status: 401, cookie: 'deleted' });
    db.tables.athletes.length = 0;
    expect(await go()).toEqual({ status: 401, cookie: 'deleted' });
  });
});
