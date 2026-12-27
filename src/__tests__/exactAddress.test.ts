// `*` in an address is `%` to PostgREST (helpers/memory-db does the same). Every lookup by address must find that address only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMemoryDb } from './helpers/memory-db';

const ME = '11111111-1111-4111-8111-111111111111';
const DANA = '22222222-2222-4222-8222-222222222222';
const REQ = '33333333-3333-4333-8333-333333333333';
const STAR = '*@example.test';
const h = vi.hoisted(() => ({ email: '', minted: [] as Array<{ email: string; meta: Record<string, unknown> }>, readFails: '' }));
const make = () => createMemoryDb({
  schema: {
    athletes: ['id', 'coach_id', 'name', 'email', 'role', 'status', 'approved', 'approved_at', 'approved_by', 'invite_token', 'group_id', 'is_super_user', 'first_seen_at', 'last_seen_at', 'onboarding_status', 'has_strava', 'strava_athlete_id', 'strava_auth', 'garmin_auth', 'is_academy', 'created_at'],
    signup_requests: ['id', 'email', 'status', 'athlete_id', 'status_secret_hash', 'approved_at', 'approved_by', 'invite_token', 'created_at'],
    coaches: ['id', 'email'], login_codes: ['id', 'email'], login_handoffs: ['challenge', 'auth_email'], email_log: ['id', 'template', 'athlete_id'], groups: ['id', 'name'], onboarding_events: ['id', 'step', 'athlete_id'],
  },
  fail: ({ table, op }) => (op === 'select' && table === h.readFails ? { code: '57014', message: 'db timeout' } : null) as never,
});
let db = make();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { email: h.email } }, error: null }) } }) }));
vi.mock('@/lib/auth/device-token', async (orig) => ({ ...(await orig<object>()), readDeviceToken: () => h.email, signDeviceToken: () => 'signed' }));
vi.mock('@/lib/auth/synthetic-session', () => ({ createSyntheticSession: async (_a: unknown, email: string, meta: Record<string, unknown>) => { h.minted.push({ email, meta }); return { session: { access_token: 'a' }, error: null }; } }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => undefined }));
vi.mock('@/lib/email', () => ({ notifyRegistrationApproved: async () => ({ ok: true }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: { athleteId: 'boss', isStaff: true, email: 'boss@example.test' } }) }));

const { claimOwnRequests, eraseSignInTraces } = await import('@/lib/account/leftovers');
const { ownLogins } = await import('@/lib/admin/logins');
const { syncApprovedJoiner } = await import('@/lib/onboarding/approval-sync');
const { verifyRequest } = await import('@/lib/auth/verify');
const { correctPendingRequest } = await import('@/lib/onboarding/signup-correction');
const { hashStatusSecret } = await import('@/lib/onboarding/signup-status');
const { POST: silent } = await import('@/app/api/auth/silent-session/route');
const { POST: invite } = await import('@/app/api/athletes/route');
const { POST: connect } = await import('@/app/api/athletes/connect/route');
const { DEVICE_COOKIE } = await import('@/lib/auth/device-token');

const c = () => db.client as never;
const t = () => db.tables;
const member = (id: string, email: string, over: object = {}) => ({ id, email, name: id, role: 'runner', status: 'active', approved: true, invite_token: null, created_at: '2026-01-01', ...over });
const ask = () => verifyRequest(new NextRequest('https://app.example/api/photos', { headers: { Authorization: 'Bearer t' } }));
const again = () => silent(new NextRequest('https://app.example/api/auth/silent-session', { method: 'POST' }));
const post = (body: object) => new NextRequest('https://app.example/api/x', { method: 'POST', body: JSON.stringify(body) });

beforeEach(() => {
  db = make(); h.minted = []; h.readFails = ''; h.email = STAR;
  t().athletes.push(member(ME, STAR), member(DANA, 'dana@example.test', { role: 'admin' }));
  t().signup_requests.push(
    { id: 'mine', email: '*@Example.test', status: 'pending', athlete_id: null },
    { id: 'dana', email: 'dana@example.test', status: 'pending', athlete_id: null },
    { id: 'one', email: 'x@example.test', status: 'pending', athlete_id: null });
});

describe('an address with * finds itself only', () => {
  it('deleting: only the own join request is claimed', async () => {
    expect(await claimOwnRequests(c(), ME, [STAR])).toBeNull();
    expect(t().signup_requests.map((r) => r.athlete_id ?? null)).toEqual([ME, null, null]);
  });

  it('deleting: only the own sign-in codes and handoffs go', async () => {
    t().login_codes.push({ id: 'c1', email: STAR }, { id: 'c2', email: 'dana@example.test' }, { id: 'c3', email: 'x@example.test' });
    t().login_handoffs.push({ challenge: 'h1', auth_email: STAR }, { challenge: 'h2', auth_email: 'dana@example.test' });
    expect(await eraseSignInTraces(c(), [STAR])).toEqual([]);
    expect(t().login_codes.map((r) => r.id)).toEqual(['c2', 'c3']);
    expect(t().login_handoffs.map((r) => r.challenge)).toEqual(['h2']);
  });

  it('a request or a code that cannot be read is an error, and nothing is written', async () => {
    h.readFails = 'signup_requests';
    expect(await claimOwnRequests(c(), ME, [STAR])).toMatch(/timeout/);
    h.readFails = 'login_codes';
    expect(await eraseSignInTraces(c(), [STAR])).toEqual([expect.stringMatching(/timeout/)]);
    expect(t().signup_requests.every((r) => r.athlete_id === null)).toBe(true);
  });

  it('the login is their own although others match the pattern', async () => {
    t().coaches.push({ id: 'k', email: 'dana@example.test' });
    expect(await ownLogins(c(), { id: ME, email: STAR })).toEqual({ emails: [STAR] });
  });

  it('approving: nobody else\'s open request is closed', async () => {
    const r = await syncApprovedJoiner({ athleteId: ME, approverEmail: null, approverIsSuperUser: false });
    expect(r.closedRequests).toBe(1);
    expect(t().signup_requests.map((x) => x.status)).toEqual(['approved', 'pending', 'pending']);
  });

  it('approving: requests that cannot be read are not "none"', async () => {
    h.readFails = 'signup_requests';
    expect(await syncApprovedJoiner({ athleteId: ME, approverEmail: null, approverIsSuperUser: false })).toMatchObject({ closedRequests: 0, emailed: false, emailReason: 'failed' });
  });

  it('photos: the member is themself, and with no row of their own nobody', async () => {
    expect(await ask()).toMatchObject({ athleteId: ME, role: 'runner' });
    t().athletes.shift();
    expect(await ask()).toBeNull();
  });

  it('a returning browser: the member gets their own row, and with no row of their own no session', async () => {
    expect((await again()).status).toBe(200);
    expect(h.minted).toEqual([{ email: STAR, meta: expect.objectContaining({ athlete_id: ME }) }]);
    t().athletes.shift();
    expect((await again()).status).toBe(401);
    expect(h.minted).toHaveLength(1);
  });

  it('a returning browser: a failed read keeps the cookie', async () => {
    h.readFails = 'athletes';
    const res = await again();
    expect(res.status).toBe(503);
    expect(res.cookies.get(DEVICE_COOKIE)).toBeUndefined();
  });

  it.each(['a_b@example.test', 'a%b@example.test', 'a\\b@example.test', 'a,(b)"c@example.test'])('%s too', async (email) => {
    h.email = email;
    t().athletes.push(member('odd', email), member('near', 'axb@example.test'));
    expect(await ask()).toMatchObject({ athleteId: 'odd' });
  });

  it('a Strava sign-in still finds its row by the Strava id', async () => {
    h.email = 'strava_77@strava.madregot.local';
    t().athletes.push(member('s', 'real@example.test', { strava_athlete_id: 77 }));
    expect((await again()).status).toBe(200);
    expect(h.minted[0].meta).toMatchObject({ athlete_id: 's' });
  });
});

describe('a new address with * is refused', () => {
  it('a staff invite', async () => {
    expect((await invite(post({ name: 'N', email: 'n*@example.test' }))).status).toBe(400);
    expect(t().athletes).toHaveLength(2);
  });

  it('typed in on a personal join link; the one already on the row is no change', async () => {
    t().athletes.push(member('new', 'new@example.test', { status: 'invited', invite_token: 'tok' }));
    const res = await connect(post({ inviteToken: 'tok', name: 'New', email: '*@gmail.com' }));
    expect(res.status).toBe(400);
    expect(t().athletes[2].email).toBe('new@example.test');
  });

  it('a correction of a waiting request, unless it is the address it already has', async () => {
    t().signup_requests.push({ id: REQ, email: 'odd*@example.test', status: 'pending', status_secret_hash: hashStatusSecret('s'.repeat(40)) });
    const fix = (email: string) => correctPendingRequest(c(), { id: REQ, secret: 's'.repeat(40) }, { email });
    expect(await fix('*@gmail.com')).toBe('invalid-email');
    expect(await fix('odd*@example.test')).toBe('updated');
  });
});
