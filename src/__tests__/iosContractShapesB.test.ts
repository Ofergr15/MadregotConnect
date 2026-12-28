import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { expectIosContract } from './helpers/ios-contract';

/**
 * Real-handler shape checks against docs/contracts/ios-routes.json for routes whose
 * existing tests either read source or would need awkward mock reuse:
 * athletes.me.get, athletes.me.put, auth.email-code.verify. Synthetic data only.
 */

const ME = '11111111-1111-4111-8111-111111111111';
const EMAIL = 'runner@example.com';

// The athletes row as PostgREST returns it for the route's select (aliases applied).
const ATHLETE_ROW = {
  id: ME, name: 'Dana Runner', email: EMAIL, garmin_auth: true, strava_auth: false, strava_enabled: false,
  data_source: 'garmin', onboarding_status: 'complete', avatar_url: null, created_at: '2026-01-01T00:00:00Z',
  birth_date: '1990-05-01', gender: 'female', shoe_size: '39', group_id: 'g1', groups: { name: 'Group 1' },
  shirt_size: 'M', phone: null, discoverable: true, pants_size: null, tights_size: null, socks_size: null,
  garmin_last_sync_at: '2026-12-10T06:00:00Z', garmin_auth_failed_at: null, strava_last_sync_at: null,
  strava_auth_failed_at: null, week_start_day: 1, height_cm: 168, weight_kg: '58.5',
  // email-code's memberFor
  status: 'active', approved: true, role: 'runner', is_academy: false,
};

let loginCode: Record<string, unknown>;

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      let isUpdate = false;
      let isDelete = false;
      const one = () => {
        if (table === 'athletes') return { data: { ...ATHLETE_ROW }, error: null };
        if (table === 'login_codes') return { data: { ...loginCode }, error: null };
        return { data: null, error: null };
      };
      const chain: Record<string, unknown> = {
        select: () => chain, update: () => { isUpdate = true; return chain; }, delete: () => { isDelete = true; return chain; },
        upsert: () => chain, insert: () => chain,
        eq: () => chain, lt: () => chain, gt: () => chain, gte: () => chain, in: () => chain, is: () => chain, order: () => chain, limit: () => chain,
        maybeSingle: () => Promise.resolve(one()),
        single: () => Promise.resolve(one()),
        then: (res: (v: unknown) => unknown) =>
          Promise.resolve({ data: table === 'login_codes' && !isUpdate ? [{ ...loginCode }] : isUpdate ? [{ id: table === 'login_codes' ? 'lc1' : ME }] : [], error: null }).then(res),
      };
      return chain;
    },
  }),
}));

vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  requireCallerForAthlete: async () => ({ denied: null, caller: { athleteId: ME, isStaff: false, isSuperUser: false } }),
}));

vi.mock('@supabase/supabase-js', async (orig) => ({
  ...(await orig<typeof import('@supabase/supabase-js')>()),
  createClient: () => ({}),
}));
vi.mock('@/lib/auth/synthetic-session', () => ({
  createSyntheticSession: async () => ({
    error: null,
    session: { access_token: 'at', refresh_token: 'rt', expires_at: 1_800_000_000, expires_in: 3600, token_type: 'bearer' },
  }),
}));
vi.mock('@/lib/auth/email-code', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/email-code')>()),
  codeMatches: () => true,
}));
vi.mock('@/lib/email', () => ({ notifyLoginCode: vi.fn(), notifyAccountClosed: vi.fn() }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: vi.fn(), deviceFromUa: () => 'test' }));

const { GET, PUT } = await import('@/app/api/athletes/me/route');
const { POST: emailCode } = await import('@/app/api/auth/email-code/route');

beforeEach(() => {
  loginCode = { id: 'lc1', code_hash: 'x', attempts: 0, expires_at: new Date(Date.now() + 600_000).toISOString() };
});

describe('iOS contract shapes (real handlers)', () => {
  it('GET /api/athletes/me → athletes.me.get', async () => {
    const res = await GET(new NextRequest(`http://x/api/athletes/me?id=${ME}`));
    expect(res.status).toBe(200);
    expectIosContract('athletes.me.get', await res.json());
  });

  it('PUT /api/athletes/me → athletes.me.put', async () => {
    const res = await PUT(new NextRequest('http://x/api/athletes/me', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: ME, name: 'Dana Runner', shoeSize: '39' }),
    }));
    expect(res.status).toBe(200);
    expectIosContract('athletes.me.put', await res.json());
  });

  it("POST /api/auth/email-code action 'verify' → auth.email-code.verify", async () => {
    const res = await emailCode(new Request('http://x/api/auth/email-code', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'verify', email: EMAIL, code: '123456' }),
    }));
    expect(res.status).toBe(200);
    expectIosContract('auth.email-code.verify', await res.json());
  });
});
