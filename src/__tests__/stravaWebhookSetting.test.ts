// GET /api/admin/strava/webhook-subscribe: is the subscription id in our setting the one Strava holds?
import { ROLES, type RoleName } from './helpers/roleGateMatrix';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ list: [] as unknown, created: {} as unknown, status: 200, user: null as unknown, calls: [] as string[] }));
// The real gate runs; only the session behind it is given.
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => (h.user ? { ok: true, user: h.user } : { ok: false, status: 401, error: 'Missing bearer token' }) }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => ({ on: false, allow: [] }) }));
vi.mock('@/lib/constants', async (orig) => ({ ...(await orig<object>()), APP_URL: 'https://app.test' }));
vi.mock('@/lib/outbound/strava-gateway', () => ({ stravaApiFetch: async (op: string) => { h.calls.push(op); return new Response(JSON.stringify(op === 'webhook_create' ? h.created : h.list), { status: h.status }); } }));
const { GET, POST, DELETE } = await import('@/app/api/admin/strava/webhook-subscribe/route');

const NEW_ID = /new id: no event is accepted until STRAVA_WEBHOOK_SUBSCRIPTION_ID is changed to it in Production and redeployed/;
const OURS = 'https://app.test/api/strava/webhook';
const get = async () => { const res = await GET(new Request('http://x')); const text = await res.text(); return { status: res.status, text, body: JSON.parse(text) }; };

beforeEach(() => {
  h.list = [{ id: 314159, callback_url: OURS }]; h.status = 200; h.user = ROLES.admin; h.calls = [];
  vi.stubEnv('STRAVA_CLIENT_ID', 'c'); vi.stubEnv('STRAVA_CLIENT_SECRET', 's'); vi.stubEnv('STRAVA_WEBHOOK_VERIFY_TOKEN', 'v');
  vi.stubEnv('STRAVA_WEBHOOK_SUBSCRIPTION_ID', '314159');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.unstubAllEnvs());

describe('the setting', () => {
  it.each([['314159', 'match', true, 'none'], [' 314159 ', 'match', true, 'none'], ['271828', 'mismatch', false, 'setting_mismatch'], ['', 'not_set', false, 'setting_missing']])('%j → %s', async (value, setting, healthy, problem) => {
    vi.stubEnv('STRAVA_WEBHOOK_SUBSCRIPTION_ID', value);
    const r = await get();
    expect(r.body).toMatchObject({ setting, healthy, problem });
    expect(r.text).not.toMatch(/314159|271828/); // the verdict, never a number
    if (!healthy) expect(r.body.diagnosis).toMatch(/don't create a new one/);
  });

  it('another address: not healthy, and the answer is to replace it', async () => {
    h.list = [{ id: 314159, callback_url: 'https://old.test/api/strava/webhook?token=abc' }];
    const r = await get();
    expect(r.body.problem).toBe('other_address');
    expect(r.text).not.toMatch(/token=/);
    expect(r.body).toMatchObject({ setting: 'match', healthy: false });
    expect(r.body.diagnosis).toMatch(/POST here to replace/);
    expect(r.body.diagnosis).toMatch(NEW_ID);
    expect(r.text).not.toMatch(/314159/);
  });

  it('no subscription: create one, then change the setting', async () => {
    h.list = [];
    const r = await get();
    expect(r.body.problem).toBe('no_subscription');
    expect(r.body.diagnosis).toMatch(/POST here to create one/);
    expect(r.body.diagnosis).toMatch(NEW_ID);
    expect(r.text).not.toMatch(/314159/);
  });

  it('POST that creates one: the new id, and that nothing is accepted before the setting is changed', async () => {
    h.list = []; h.created = { id: 161803 };
    const body = await (await POST(new Request('http://x', { method: 'POST' }))).json();
    expect(body.subscription).toEqual({ id: 161803 });
    expect(body.nextStep).toMatch(NEW_ID);
  });
});

describe('Strava does not answer the list', () => {
  it('GET: an error with a code, not "no subscription exists"', async () => {
    h.status = 429; h.list = { message: 'Rate Limit Exceeded' };
    const r = await get();
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: 'Lookup failed', code: 'strava_lookup_failed' });
  });
  it('POST: nothing is created or removed', async () => {
    h.status = 500; h.list = {};
    const res = await POST(new Request('http://x', { method: 'POST' }));
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('strava_subscribe_failed');
    expect(h.calls).toEqual(['webhook_list']);
  });
});

describe('admins only', () => {
  const HANDLERS = { GET, POST, DELETE };
  const methods = Object.keys(HANDLERS) as Array<keyof typeof HANDLERS>;
  const call = (method: keyof typeof HANDLERS) => HANDLERS[method](new Request('http://x', { method }));
  const refused: RoleName[] = ['coach', 'academyCoach', 'academyManager', 'approver', 'runner'];

  it.each(methods.flatMap((m) => refused.map((r) => [m, r] as const)))('%s as %s: refused with a code, Strava not asked', async (method, role) => {
    h.user = ROLES[role];
    const res = await call(method);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Admin access required', code: 'forbidden' });
    expect(h.calls).toEqual([]);
  });

  it.each(methods.flatMap((m) => (['admin', 'super'] as const).map((r) => [m, r] as const)))('%s as %s: passes', async (method, role) => {
    h.user = ROLES[role];
    expect((await call(method)).status).toBe(200);
    expect(h.calls[0]).toBe('webhook_list');
  });

  it.each(methods)('%s with no session: 401, Strava not asked', async (method) => {
    h.user = null;
    expect((await call(method)).status).toBe(401);
    expect(h.calls).toEqual([]);
  });
});
