// Connecting or signing in with Strava must not take a member's own photo. The real callback on an in-memory DB:
// the token exchange is a fetch stub, the session is a stub. Synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const db = createMemoryDb({
  schema: {
    athletes: ['id', 'name', 'email', 'role', 'status', 'approved', 'created_at', 'first_seen_at', 'last_seen_at', 'invite_token', 'strava_athlete_id',
      'strava_auth', 'garmin_auth', 'strava_enabled', 'data_source', 'avatar_url', 'coach_id', 'onboarding_status'],
    signup_requests: ['athlete_id', 'full_name'],
    coaches: ['id', 'email', 'name'],
    login_handoffs: ['id', 'challenge', 'auth_email', 'expires_at'],
    app_settings: ['key', 'value', 'updated_at'],
  },
  unique: { athletes: [['strava_athlete_id']], app_settings: [['key']] },
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
// The sign-up as it was: a stranger from Strava gets a waiting row (with the one form on, they are sent to /register and nothing is written).
vi.mock('@/lib/join/signup-flow-server', () => ({ signupFlowSwitches: async () => ({ on: false, u21: false }) }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db.client }));
vi.mock('@/lib/auth/synthetic-session', () => ({
  createSyntheticSession: async () => ({ session: { access_token: 'a', refresh_token: 'r', expires_in: 3600, token_type: 'bearer' }, user: { id: 'u' }, error: null }),
}));
vi.mock('@/lib/auth/merge-athletes', () => ({ mergeAthleteRows: async () => ({ merged: true }) }));
vi.mock('@/lib/auth/invite-token', async (orig) => ({ ...(await orig<typeof import('@/lib/auth/invite-token')>()), inviteTokenSpent: async () => false }));
vi.mock('@/lib/signup-queue', () => ({ queuePendingStravaSignup: async () => undefined }));
vi.mock('@/lib/onboarding/events', () => ({ deviceFromUa: () => 'test', recordOnbEvent: async () => undefined }));

import { reserveLinkState, signLinkState } from '@/lib/strava/link-state';

const ME = '00000000-0000-4000-8000-0000000000a1';
const TOKEN = 'ab12cd34'.repeat(4);
const UPLOADED = `https://example.supabase.co/storage/v1/object/public/avatars/${ME}/one.jpg`;
const GOOGLE = 'https://lh3.googleusercontent.com/a/one=s96-c';
const OLD_STRAVA = 'https://dgalywyr863hv.cloudfront.net/pictures/athletes/555/1/1/large.jpg';
const NEW_STRAVA = 'https://dgalywyr863hv.cloudfront.net/pictures/athletes/555/2/2/large.jpg';
const GREY = 'https://d3nn82uaxijpm6.cloudfront.net/assets/avatar/athlete/large-800a7033.png';

let profile: string | null = NEW_STRAVA;
const env: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ['ENCRYPTION_KEY', 'STRAVA_CLIENT_ID', 'STRAVA_CLIENT_SECRET', 'NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) env[k] = process.env[k];
  Object.assign(process.env, { ENCRYPTION_KEY: 'ab'.repeat(32), STRAVA_CLIENT_ID: 'test', STRAVA_CLIENT_SECRET: 'test', NEXT_PUBLIC_SUPABASE_URL: 'http://localhost', SUPABASE_SERVICE_ROLE_KEY: 'test' });
  profile = NEW_STRAVA;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    access_token: 'at', refresh_token: 'rt', expires_at: 9999999999, athlete: { id: 555, firstname: 'Dana', lastname: 'Levi', profile },
  }), { status: 200 })));
  for (const t of Object.values(db.tables)) t.length = 0;
});
afterEach(() => { for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } vi.unstubAllGlobals(); });

const member = (avatar_url: string | null, over: Record<string, unknown> = {}) => db.tables.athletes.push({
  id: ME, name: 'Dana Levi', email: 'dana@example.test', role: 'runner', status: 'active', approved: true, created_at: '2026-01-01T00:00:00Z', first_seen_at: null,
  last_seen_at: null, invite_token: null, strava_athlete_id: null, strava_auth: null, garmin_auth: 'g', strava_enabled: false, data_source: 'garmin', avatar_url, coach_id: 'c',
  onboarding_status: null, ...over,
});
const me = () => db.tables.athletes.find((a) => a.id === ME)!;
async function callback(state: string) {
  const { GET } = await import('@/app/api/strava/callback/route');
  return GET(new Request(`https://www.madregot.app/api/strava/callback?code=c&state=${encodeURIComponent(state)}`));
}

const DOORS: Array<[string, (avatar: string | null) => Promise<unknown>]> = [
  ['connecting from the profile', async (avatar) => {
    member(avatar);
    const state = signLinkState(ME)!;
    await reserveLinkState(db.client, state, ME);
    return callback(state);
  }],
  ['signing in with Strava', async (avatar) => { member(avatar, { strava_athlete_id: 555 }); return callback('login'); }],
  ['the personal join link', async (avatar) => { member(avatar, { status: 'invited', invite_token: TOKEN }); return callback(`join:${TOKEN}`); }],
];

describe.each(DOORS)('%s', (_door, go) => {
  it.each([['uploaded here', UPLOADED], ['from Google', GOOGLE]])('keeps a photo %s', async (_n, own) => {
    await go(own);
    expect(me().strava_auth, 'Strava itself is connected').toEqual(expect.any(String));
    expect(me().avatar_url).toBe(own);
  });
  it.each([['no photo', null], ['an older Strava photo', OLD_STRAVA], ["Strava's grey stand-in", GREY]])("takes Strava's photo over %s", async (_n, stored) => {
    await go(stored);
    expect(me().avatar_url).toBe(NEW_STRAVA);
  });
  it("never stores Strava's grey stand-in, and keeps the older Strava photo", async () => {
    profile = GREY;
    await go(OLD_STRAVA);
    expect(me().strava_auth).toEqual(expect.any(String));
    expect(me().avatar_url).toBe(OLD_STRAVA);
  });
});

describe('somebody new', () => {
  it.each([['their Strava photo', NEW_STRAVA, NEW_STRAVA], ['no grey stand-in', GREY, null]])('starts with %s', async (_n, from, stored) => {
    profile = from;
    await callback('login');
    expect(db.tables.athletes).toHaveLength(1);
    expect(db.tables.athletes[0].avatar_url ?? null).toBe(stored);
  });
});
