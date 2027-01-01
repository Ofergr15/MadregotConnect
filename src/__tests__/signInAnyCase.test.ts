// Row 77 (`signin_any_case`): a member stored as "Noa@…" signs in as "noa@…". And row 112 (`removed_reason_line`): one line
// for a removed person whose session ends. Real routes on an in-memory DB. FIXTURE people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMemoryDb, type MemoryDbOptions } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

const NOA = '11111111-1111-4111-8111-111111111111';
const TWO = '22222222-2222-4222-8222-222222222222';
const EMAIL = 'noa_b@example.test';
let db = createMemoryDb({ schema: {} });
let email = EMAIL;
const mails: Array<[string, string]> = [];
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t: string) => db.client.from(t), auth: { getUser: async () => ({ data: { user: { email } }, error: null }) } }) }));
vi.mock('@/lib/auth/local-jwt', async (orig) => ({ ...(await orig<object>()), verifyAccessTokenLocally: async () => ({ kind: 'valid', email }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => undefined }));
vi.mock('@/lib/onboarding/events', async (orig) => ({ ...(await orig<object>()), recordOnbEvent: async () => undefined }));
vi.mock('@/lib/email', () => ({
  notifyLoginCode: async (o: { athleteId: string }) => { mails.push(['code', o.athleteId]); return { ok: true, status: 'sent' }; },
  notifyAccountClosed: async (o: { athleteId: string }) => { mails.push(['closed', o.athleteId]); return { ok: true, status: 'sent' }; },
}));
const { requireSession, clearSessionCache } = await import('@/lib/auth-session');
const { POST: emailCode } = await import('@/app/api/auth/email-code/route');
const { POST: resolveRole } = await import('@/app/api/auth/resolve-role/route');
const { GET: me } = await import('@/app/api/auth/me/route');
const { POST: refresh } = await import('@/app/api/native/auth/refresh/route');
const { memberInOtherLetters } = await import('@/lib/auth/email-row');
const { ENDED_LINE } = await import('@/lib/auth/ended-line');

const add = (id: string, address: string, over: object = {}) => db.tables.athletes.push({ id, coach_id: COACH_ID, name: 'Noa Test', email: address, role: 'runner', extra_roles: [], group_id: null, status: 'active', approved: true, created_at: '2026-01-01', is_super_user: false, is_approver: false, is_core_runner: false, is_academy: false, ...over });
const turnOn = (feature: string, athlete?: string) => db.tables.feature_enablements.push({ id: feature, feature, scope_type: athlete ? 'athlete' : 'club', scope_id: athlete ?? '*', enabled: true });
const send = async (address = EMAIL) => {
  const r = await emailCode(new Request('http://x/api/auth/email-code', { method: 'POST', body: JSON.stringify({ action: 'send', email: address }) }));
  return JSON.stringify([r.status, await r.json()]);
};
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const headers = () => ({ authorization: `Bearer ${b64({ alg: 'ES256' })}.${b64({ email, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig` });
const session = async () => {
  clearSessionCache();
  const r = await requireSession(new Request('https://www.madregot.app/api/feed', { headers: headers() }));
  return r.ok ? r.user.athleteId : `${r.status} ${r.error}`;
};
const role = async () => {
  const r = await resolveRole(new NextRequest('https://www.madregot.app/api/auth/resolve-role', { method: 'POST', headers: headers(), body: '{}' }));
  return { status: r.status, id: (await r.json()).athlete?.id };
};
const start = (o: Partial<MemoryDbOptions> = {}) => {
  db = createMemoryDb({ schema: {
    athletes: ['id', 'coach_id', 'name', 'email', 'role', 'extra_roles', 'group_id', 'status', 'approved', 'created_at', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'strava_enabled', 'data_source', 'avatar_url', 'garmin_auth_failed_at', 'garmin_connected_at',
      'garmin_connected_via', 'is_super_user', 'is_approver', 'is_core_runner', 'is_academy', 'is_story_editor', 'first_seen_at', 'last_seen_at', 'apple_sub', 'invite_token', 'onboarding_status', 'setup_progress'],
    coaches: ['id', 'email', 'name', 'role'], login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'], signup_requests: ['id', 'athlete_id', 'full_name', 'email', 'status', 'created_at'],
    feature_enablements: ['id', 'feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  }, ...o });
};
const NOBODY = '403 No membership found for this account';

beforeEach(() => {
  email = EMAIL; mails.length = 0; start();
  for (const [k, v] of Object.entries({ ENCRYPTION_KEY: 'ab'.repeat(32), NEXT_PUBLIC_SUPABASE_URL: 'http://localhost', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'k', SUPABASE_SERVICE_ROLE_KEY: 't' })) vi.stubEnv(k, v);
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

describe('capital letters in the address', () => {
  it('off: exactly the stored letters, as before', async () => {
    add(NOA, 'Noa_B@Example.test');
    await send();
    expect(mails).toEqual([]);
    // The send itself also looks for a waiting request, in any letters (lib/auth/why-no-code): only the session is counted here.
    db.log.length = 0;
    expect(await session()).toBe(NOBODY);
    expect(db.log.some((q) => q.filters.some((f) => f.includes('ilike')))).toBe(false);
  });

  it.each([['the club', undefined], ['this member', NOA]])('on for %s: the code, the session and the role are the member\'s', async (_n, who) => {
    add(NOA, 'Noa_B@Example.test'); turnOn('signin_any_case', who);
    await send();
    expect(mails).toEqual([['code', NOA]]);
    expect(await session()).toBe(NOA);
    expect(await role()).toEqual({ status: 200, id: NOA });
    expect(db.tables.athletes).toHaveLength(1);
  });

  it('on for somebody else: not for this member', async () => {
    add(NOA, 'Noa_B@Example.test'); turnOn('signin_any_case', TWO);
    expect(await session()).toBe(NOBODY);
  });

  it('the exact address always wins, and two in other letters are nobody', async () => {
    turnOn('signin_any_case');
    add(NOA, 'Noa_B@Example.test'); add(TWO, EMAIL);
    expect(await session()).toBe(TWO);
    db.tables.athletes[1].email = 'NOA_B@example.test';
    expect(await session()).toBe(NOBODY);
    expect((await role()).status).toBe(500);
    expect(db.tables.athletes).toHaveLength(2);
    await send();
    expect(mails).toEqual([]);
  });

  it.each([NOA, TWO])('two in other letters, on for one of them by name (%s): nobody, whichever is read first', async (who) => {
    turnOn('signin_any_case', who);
    add(NOA, 'Noa_B@Example.test'); add(TWO, 'NOA_B@example.test');
    expect(await memberInOtherLetters(db.client, EMAIL)).toBe('many');
    db.tables.athletes.reverse();
    expect(await memberInOtherLetters(db.client, EMAIL)).toBe('many');
  });

  it('_ stands for no other letter', async () => {
    turnOn('signin_any_case'); add(NOA, 'NoaXB@example.test');
    expect(await memberInOtherLetters(db.client, EMAIL)).toBeNull();
  });

  it('the screen says the same for a member, a removed one, two of them and a stranger', async () => {
    turnOn('signin_any_case');
    const stranger = await send();
    add(NOA, 'Noa_B@Example.test');
    expect(await send()).toBe(stranger);
    db.tables.athletes[0].status = 'removed';
    expect(await send()).toBe(stranger);
    add(TWO, 'NOA_B@example.test');
    expect(await send()).toBe(stranger);
    expect(mails).toEqual([['code', NOA], ['closed', NOA]]);
  });

  it('a removed member stays out in any letters', async () => {
    turnOn('signin_any_case'); add(NOA, 'Noa_B@Example.test', { status: 'removed' });
    expect(await session()).toBe('403 account-inactive');
  });

  it('a read that failed is never "no member"', async () => {
    start({ fail: (q) => (q.filters.some((f) => f.includes('ilike')) ? { code: '57014', message: 'timeout' } : null) });
    turnOn('signin_any_case');
    expect(await session()).toMatch(/^503/);
    expect((await role()).status).toBe(500);
    expect(db.tables.athletes).toEqual([]);
  });
});

describe('the line for a removed person', () => {
  const gate = async () => { clearSessionCache(); const r = await me(new Request('https://www.madregot.app/api/auth/me', { headers: { ...headers(), 'x-session-gate': '1' } })); return { status: r.status, body: await r.json() }; };
  const renew = async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_in: 3600, user: { email } })));
    const r = await refresh(new Request('https://www.madregot.app/api/native/auth/refresh', { method: 'POST', body: JSON.stringify({ refresh_token: 'x' }) }));
    return { status: r.status, body: await r.json() };
  };

  it('off: the same answers without it', async () => {
    add(NOA, EMAIL, { status: 'removed' });
    expect(await gate()).toEqual({ status: 401, body: { error: 'Account is not active', code: 'account_inactive' } });
    expect(await renew()).toEqual({ status: 401, body: { error: 'account_inactive', error_description: 'Account is not active' } });
  });

  it('on: one line in both languages, on the two answers that end a session', async () => {
    add(NOA, EMAIL, { status: 'removed' }); turnOn('removed_reason_line');
    expect(await gate()).toEqual({ status: 401, body: { error: 'Account is not active', code: 'account_inactive', message: ENDED_LINE } });
    expect((await renew()).body).toEqual({ error: 'account_inactive', error_description: 'Account is not active', message: ENDED_LINE });
  });

  it('never on the screen that only has a typed address, and not for a living member', async () => {
    turnOn('removed_reason_line');
    const stranger = await send();
    add(NOA, EMAIL, { status: 'removed' });
    expect(await send()).toBe(stranger);
    db.tables.athletes[0].status = 'active';
    expect((await gate()).status).toBe(200);
    expect((await renew()).status).toBe(200);
  });
});
