// native_strava_in_use (off): the Strava account is on another member's row. The app hears that, never whose row it is.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const h = vi.hoisted(() => ({ on: true as boolean | 'unread', freed: 'none' as 'none' | 'released' | 'error', asked: [] as unknown[] }));
const ME = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const db = createMemoryDb({
  schema: {
    app_settings: ['key', 'value', 'updated_at'],
    athletes: ['id', 'garmin_auth', 'strava_auth', 'strava_auth_failed_at', 'strava_athlete_id', 'strava_enabled', 'strava_connected_at', 'data_source', 'avatar_url'],
  },
  unique: { app_settings: [['key']], athletes: [['strava_athlete_id']] },
});
vi.mock('@sentry/nextjs', () => ({ captureMessage: () => {} }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/data-sources/after-connect', () => ({ afterStravaConnect: () => ({ syncStarted: true }) }));
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<object>()),
  isFeatureEnabled: async (key: string, id: string) => {
    h.asked.push([key, id]);
    if (h.on === 'unread') throw new Error('down');
    return h.on;
  },
}));
vi.mock('@/lib/account/release-strava', () => ({
  releaseStravaFromDeleted: async () => {
    if (h.freed === 'released') db.tables.athletes.find((a) => a.id === OTHER)!.strava_athlete_id = null;
    return h.freed;
  },
}));

import { GET } from '@/app/api/strava/callback/route';
import { reserveLinkState, signLinkState } from '@/lib/strava/link-state';

const PLAIN = 'madregot://data-sources/strava?result=error';
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const back = async (from: 'app' | 'web' = 'app') => {
  const state = signLinkState(ME)!;
  if (from === 'app') await reserveLinkState(db.client, state, ME, 'app');
  else await reserveLinkState(db.client, state, ME);
  const u = new URL('https://www.madregot.app/api/strava/callback');
  u.searchParams.set('state', state); u.searchParams.set('code', 'c');
  return (await GET(new Request(u))).headers.get('location')!;
};

const env: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ['ENCRYPTION_KEY', 'STRAVA_CLIENT_ID', 'STRAVA_CLIENT_SECRET']) env[k] = process.env[k];
  process.env.ENCRYPTION_KEY = 'ab'.repeat(32);
  process.env.STRAVA_CLIENT_ID = 'c'; process.env.STRAVA_CLIENT_SECRET = 's';
  h.on = true; h.freed = 'none'; h.asked.length = 0;
  db.tables.app_settings.length = 0; db.tables.athletes.length = 0;
  for (const id of [ME, OTHER]) db.tables.athletes.push({ id, garmin_auth: null, strava_auth: null, strava_auth_failed_at: null, strava_athlete_id: null, data_source: null });
  row(OTHER).strava_athlete_id = 777; row(OTHER).strava_auth = 'theirs';
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_at: 9999999999, athlete: { id: 777 } }), { status: 200 })));
  for (const m of ['error', 'info', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => {
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('a Strava account that is on another member\'s row', () => {
  it('on: the app gets the reason and nothing about the other row, which stays as it was', async () => {
    const to = await back();
    expect(to).toBe(`${PLAIN}&reason=strava_in_use`);
    expect(to).not.toContain(OTHER);
    expect(h.asked).toContainEqual(['native_strava_in_use', ME]);
    expect(row(OTHER)).toMatchObject({ strava_athlete_id: 777, strava_auth: 'theirs' });
    expect(row(ME)).toMatchObject({ strava_athlete_id: null, strava_auth: null });
  });
  it.each([[false], ['unread' as const]])('switch %s: the answer it always gave', async (on) => {
    h.on = on;
    expect(await back()).toBe(PLAIN);
  });
  it('whose row it is was not read: not said to be taken', async () => {
    h.freed = 'error';
    expect(await back()).toBe(PLAIN);
  });
  it('a deleted member\'s row is freed and the connect goes through', async () => {
    h.freed = 'released';
    expect(await back()).toContain('result=connected');
    expect(row(ME).strava_athlete_id).toBe(777);
  });
  it('my own row was removed meanwhile: a failed save, not a taken account', async () => {
    row(OTHER).strava_athlete_id = null;
    db.tables.athletes.splice(db.tables.athletes.findIndex((a) => a.id === ME), 1);
    expect(await back()).not.toContain('strava_in_use');
  });
  it('the website keeps its own answer', async () => {
    const to = await back('web');
    expect(to).toContain('reason=save_failed');
    expect(to).not.toContain('strava_in_use');
  });
});
