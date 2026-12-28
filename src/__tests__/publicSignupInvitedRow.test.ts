// POST /api/public/signup from somebody who has an 'invited' row that nobody approved. It answered "you already have
// an account", and the code sign-in never mails such a row: a circle. They ask like anybody else now. The real routes
// on an in-memory DB; synthetic people only, no mail leaves.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID as uuid } from 'node:crypto';
import { createMemoryDb } from './helpers/memory-db';

let failing = false;
const make = () => createMemoryDb({
  schema: {
    signup_requests: ['id', 'email', 'status', 'source', 'group_id', 'full_name', 'phone', 'intake', 'channel', 'status_secret_hash', 'apple_sub', 'athlete_id', 'created_at'],
    athletes: ['id', 'email', 'name', 'status', 'approved', 'is_academy', 'group_id', 'role'],
    groups: ['id', 'name', 'coach_id'],
    login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
  },
  defaults: { signup_requests: () => ({ id: uuid(), created_at: new Date().toISOString() }) },
  fail: (q) => (failing && q.table === 'athletes' && q.columns?.includes('is_academy') ? { code: 'XX000', message: 'down' } : null),
});
let db = make();
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => db.client.from(t) }) }));

const sent = vi.hoisted(() => [] as Array<{ template: string; to: string | string[] }>);
const pushed = vi.hoisted(() => [] as Array<{ url: string }>);
const stamped = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/email/send', () => ({ sendEmail: async (m: (typeof sent)[number]) => { sent.push(m); return { ok: true }; } }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async (n: (typeof pushed)[number]) => { pushed.push(n); } }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => {}, deviceFromUa: () => 'test' }));
vi.mock('@/lib/auth/apple-signup', () => ({ isHiddenAddress: () => false, answersWithProof: () => undefined, verifiedSignupAppleSub: async () => ({ sub: 'sub-1', provenEmail: null }), stampSignupAppleSub: async (_d: unknown, id: string) => { stamped.push(id); } }));

const { POST } = await import('@/app/api/public/signup/route');
let ip = 0;
const send = async (who: string, more: object = {}) => {
  const r = await POST(new Request('https://x.test/', { method: 'POST', headers: { 'x-forwarded-for': `10.8.0.${++ip}` }, body: JSON.stringify({ email: `${who}@example.test`, fullName: 'Dana Levi', onb: 'v2', ...more }) }));
  return { status: r.status, json: await r.json() };
};
const requests = (who: string) => db.tables.signup_requests.filter((r) => r.email === `${who}@example.test`);
const NEW = { status: 200, json: { ok: true, state: 'new', request: { id: expect.any(String), secret: expect.any(String), createdAt: expect.any(String) } } };

beforeEach(() => {
  vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = make(); failing = false; sent.length = 0; pushed.length = 0; stamped.length = 0;
  for (const [who, approved, is_academy] of [['invited', false, false], ['legacy', null, false], ['academy', false, true], ['letin', true, false]] as const) {
    db.tables.athletes.push({ id: uuid(), email: `${who}@example.test`, name: 'Dana Levi', status: 'invited', approved, is_academy });
  }
});

describe.each(['invited', 'legacy'])('%s: a row nobody approved', (who) => {
  it('gets the answer of somebody the club does not know, a request and a key', async () => {
    expect(await send(who)).toEqual(NEW);
    expect(await send('stranger')).toEqual(NEW);
    // No athlete on it: its sender proved no address, and may still correct the one on it.
    expect(requests(who)).toEqual([expect.objectContaining({ status: 'pending' })]);
    expect(requests(who)[0].athlete_id ?? null).toBeNull();
  });

  it('staff are told once, and the row itself stays as it was: no approval', async () => {
    const before = structuredClone(db.tables.athletes);
    await send(who);
    expect(await send(who)).toEqual({ status: 200, json: { ok: true, state: 'pending' } });
    expect(sent.map((m) => m.template)).toEqual(['admin_new_signup_request', 'registration_received']);
    expect(pushed).toHaveLength(1);
    expect(db.tables.athletes).toEqual(before);
  });

  it('an Apple ID sent with the form is not kept for a row that was here before', async () => {
    expect(await send(who, { appleIdentityToken: 'x', appleNonce: 'y' })).toEqual(NEW);
    expect(stamped).toEqual([]);
    await send('stranger', { appleIdentityToken: 'x', appleNonce: 'y' });
    expect(stamped).toHaveLength(1);
  });
});

it('an academy applicant is told that they wait, and nothing is written or sent', async () => {
  expect(await send('academy')).toEqual({ status: 200, json: { ok: true, state: 'pending' } });
  expect(db.tables.signup_requests).toEqual([]);
  expect([sent, pushed]).toEqual([[], []]);
});

it('approved and not in yet: "you have an account", as before, because a code is mailed to them', async () => {
  expect(await send('letin')).toEqual({ status: 200, json: { ok: true, state: 'member' } });
  expect(requests('letin').map((r) => r.status)).toEqual(['member']);
  expect(sent).toEqual([]);
});

it('the row could not be read: the answer it always was', async () => {
  failing = true;
  expect(await send('invited')).toEqual({ status: 200, json: { ok: true, state: 'member' } });
  expect(sent).toEqual([]);
});

it('the code sign-in still mails nothing to a row nobody approved', async () => {
  const code = await import('@/app/api/auth/email-code/route');
  const r = await code.POST(new Request('https://x.test/', { method: 'POST', body: JSON.stringify({ action: 'send', email: 'invited@example.test' }) }));
  expect([r.status, await r.json()]).toEqual([200, { ok: true }]);
  expect(sent).toEqual([]);
  expect(db.tables.login_codes).toEqual([]);
});

describe('an address of the club\'s own invite link', () => {
  const at = 'public-0123456789abcdef@invite.madregot.app';
  const INVALID = { status: 400, json: { error: 'invalid-email' } };
  it('is an ordinary invalid address: nothing is written, nobody is told', async () => {
    db.tables.athletes.push({ id: uuid(), email: at, name: 'Public Invite', status: 'invited', approved: null, is_academy: false });
    const before = structuredClone([db.tables.athletes, db.tables.signup_requests]);
    expect(await send('x', { email: 'not an address' })).toEqual(INVALID);
    for (const email of [at, ` ${at.toUpperCase()} `, 'other@invite.madregot.app']) expect(await send('x', { email })).toEqual(INVALID);
    expect([db.tables.athletes, db.tables.signup_requests]).toEqual(before);
    expect([sent, pushed]).toEqual([[], []]);
  });
  it('is refused as a correction too, and the request stays as it was', async () => {
    const { json } = await send('stranger');
    const before = structuredClone(db.tables.signup_requests);
    sent.length = 0; pushed.length = 0;
    expect(await send('x', { email: at, request: { id: json.request.id, secret: json.request.secret } })).toEqual(INVALID);
    expect(db.tables.signup_requests).toEqual(before);
    expect([sent, pushed]).toEqual([[], []]);
  });
  it('an address that only looks like it goes on as before', async () => {
    expect(await send('x', { email: 'dana@invite.madregot.app.example.test' })).toEqual(NEW);
  });
});
