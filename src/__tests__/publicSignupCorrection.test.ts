// POST /api/public/signup with `request: { id, secret }` corrects the caller's own waiting
// request. The real route on an in-memory DB; synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { hashStatusSecret, newStatusSecret } from '@/lib/onboarding/signup-status';
import { randomUUID as uuid } from 'node:crypto';
import { createMemoryDb, uid } from './helpers/memory-db';

const REQUEST_COLS = ['id', 'email', 'status', 'source', 'group_id', 'full_name', 'phone', 'intake', 'channel', 'status_secret_hash', 'apple_sub', 'athlete_id', 'created_at', 'status_grant_used_at'];
const make = (cols = REQUEST_COLS) => createMemoryDb({
  schema: { signup_requests: cols, athletes: ['id', 'email', 'name', 'status', 'approved', 'is_academy'], groups: ['id', 'name', 'coach_id'] },
  defaults: { signup_requests: () => ({ id: uid(), created_at: new Date().toISOString() }) },
});
let db = make();
/** Runs just before a write to signup_requests: a decision landing between the read and the write. */
let beforeWrite: (() => void) | null = null;
/** 083's partial unique index: one PENDING request per address. */
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    rpc: async (_f: string, a: { p_name: string }) => {
      if (!leases) return { data: null, error: { code: '42883' } };
      if (leases.has(a.p_name)) return { data: false, error: null };
      leases.add(a.p_name);
      return { data: true, error: null };
    },
    from: (t: string) => {
      const q = (db.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown> }).from(t);
      if (t !== 'signup_requests') return q;
      const update = q.update.bind(q);
      q.update = (patch: unknown) => {
        beforeWrite?.();
        const p = patch as { email?: string };
        const clash = p.email && db.tables.signup_requests.some((r) => r.status === 'pending' && r.email === p.email && r.id !== current);
        if (clash) { const c: any = { eq: () => c, is: () => c, select: async () => ({ data: null, error: { code: '23505', message: 'duplicate' } }) }; return c; }
        return update(patch);
      };
      return q;
    },
  }),
}));
let current = '';
const mail = vi.hoisted(() => ({ admin: vi.fn(async () => {}), got: vi.fn(async () => {}) }));
vi.mock('@/lib/email', () => ({ notifyAdminNewSignupRequest: mail.admin, notifyRegistrationReceived: mail.got }));
const push = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: push }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: vi.fn(async () => {}), deviceFromUa: () => 'test' }));
vi.mock('@/lib/athletes/test-accounts', () => ({ testOnlyGroupIds: async () => new Set<string>() }));

const { POST } = await import('@/app/api/public/signup/route');
let ip = 0;
const send = async (body: object) => {
  const r = await POST(new Request('https://x.test/api/public/signup', { method: 'POST', headers: { 'x-forwarded-for': `10.3.${++ip}.1` }, body: JSON.stringify(body) }));
  return { status: r.status, json: await r.json() };
};
const SECRET = newStatusSecret();
/** One request per test: the hour's count is kept per request. */
let ID = '';
/** Migration 355's lease, or a database without it. */
let leases: Set<string> | null = null;
const row = () => db.tables.signup_requests.find((r) => r.id === ID)!;
const silent = () => expect(mail.admin.mock.calls.length + mail.got.mock.calls.length + push.mock.calls.length).toBe(0);

beforeEach(() => {
  db = make(); current = ID = uuid(); key.id = ID; leases = null; beforeWrite = null;
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db.tables.groups.push({ id: 'g1', name: 'Group 1', coach_id: COACH_ID }, { id: 'g2', name: 'Group 2', coach_id: COACH_ID });
  db.tables.signup_requests.push({ id: ID, email: 'noa@example.test', status: 'pending', source: 'public-form', group_id: 'g1', full_name: 'Noa', phone: '0500000000', intake: { race: 'a' }, status_secret_hash: hashStatusSecret(SECRET), apple_sub: 'apple', athlete_id: null });
});
const key = { id: '', secret: SECRET };

describe('the key fits', () => {
  it('everything is corrected on the same row: no second row, nobody alerted', async () => {
    const r = await send({ email: ' Noa.New@Example.test ', fullName: 'Noa Barak', phone: '0521234567', groupId: 'g2', intake: { race: 'טבריה' }, onb: 'v2', request: key });
    expect(r).toEqual({ status: 200, json: { ok: true, state: 'pending', updated: true } });
    expect(db.tables.signup_requests).toHaveLength(1);
    expect(row()).toMatchObject({ email: 'noa.new@example.test', full_name: 'Noa Barak', phone: '0521234567', group_id: 'g2', status: 'pending', apple_sub: 'apple', status_secret_hash: hashStatusSecret(SECRET) });
    expect(row().status_grant_used_at ?? null).toBeNull();
    expect(row().intake.race).toBe('טבריה');
    silent();
  });

  it('what is not sent stays; blank clears the phone and the pack; an unknown pack keeps the old one', async () => {
    await send({ email: 'noa@example.test', request: key });
    expect(row()).toMatchObject({ full_name: 'Noa', phone: '0500000000', group_id: 'g1', intake: { race: 'a' } });
    await send({ email: 'noa@example.test', groupId: 'nope', phone: '12', request: key });
    expect(row()).toMatchObject({ phone: '0500000000', group_id: 'g1' });
    await send({ email: 'noa@example.test', groupId: null, phone: ' ', request: key });
    expect(row()).toMatchObject({ phone: null, group_id: null });
  });

  it('a new request alerts once, only those who can approve; its own correction alerts nobody', async () => {
    const made = await send({ email: 'gil@example.test', fullName: 'Gil', groupId: 'g1' });
    expect(made.json).toMatchObject({ ok: true, state: 'new', request: { secret: expect.any(String) } });
    expect(push.mock.calls).toEqual([[expect.objectContaining({ kind: 'signup_request', approversOnly: true })]]);
    current = made.json.request.id;
    const fixed = await send({ email: 'gil.new@example.test', fullName: 'Gil', request: made.json.request });
    expect(fixed.json).toMatchObject({ updated: true });
    expect(push).toHaveBeenCalledTimes(1);
    expect(mail.admin).toHaveBeenCalledTimes(1);
    expect(db.tables.signup_requests.filter((r) => r.full_name === 'Gil').map((r) => r.email)).toEqual(['gil.new@example.test']);
  });

  it('a request whose address Apple proved is corrected as before, and the proof speaks for that address alone', async () => {
    vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
    const { addressProven, provenByApple, readJoiner, withJoiner } = await import('@/lib/join-flow/joiner');
    row().intake = withJoiner({ race: 'a' }, provenByApple('noa@example.test'));
    expect((await send({ email: 'noa@example.test', intake: { race: 'טבריה' }, request: key })).json.updated).toBe(true);
    expect(row().intake.race).toBe('טבריה');
    expect(addressProven(row().intake, row().email)).toBe(true);
    expect((await send({ email: 'typed@example.test', request: key })).json).toMatchObject({ state: 'pending', updated: true });
    expect(row().email).toBe('typed@example.test');
    expect(readJoiner(row().intake)).not.toBeNull();
    expect(addressProven(row().intake, row().email)).toBe(false);
  });

  it('it can be corrected again with the same key', async () => {
    await send({ email: 'b@example.test', request: key });
    expect((await send({ email: 'c@example.test', request: key })).json.updated).toBe(true);
    expect(db.tables.signup_requests).toHaveLength(1);
  });

  it.each(['approved', 'rejected', 'member'])('already %s: refused, nothing written', async (status) => {
    row().status = status;
    const before = JSON.stringify(row());
    expect(await send({ email: 'x@example.test', fullName: 'X', request: key })).toEqual({ status: 409, json: { error: 'already-decided' } });
    expect(JSON.stringify(db.tables.signup_requests)).toBe(`[${before}]`);
    silent();
  });

  it('decided between the read and the write: the decision stands', async () => {
    beforeWrite = () => { row().status = 'approved'; };
    expect((await send({ email: 'x@example.test', request: key })).status).toBe(409);
    expect(row()).toMatchObject({ status: 'approved', email: 'noa@example.test' });
  });

  it("another person's waiting address, or a member's: nothing changes", async () => {
    db.tables.signup_requests.push({ id: uid(), email: 'taken@example.test', status: 'pending' });
    expect(await send({ email: 'taken@example.test', request: key })).toEqual({ status: 409, json: { error: 'email-in-queue' } });
    db.tables.athletes.push({ id: 'a', email: 'member@example.test', name: 'M' });
    expect(await send({ email: 'member@example.test', request: key })).toEqual({ status: 200, json: { ok: true, state: 'member', updated: false } });
    expect(row().email).toBe('noa@example.test');
    expect(db.tables.signup_requests).toHaveLength(2);
    silent();
  });
});

describe('five tries an hour for one request', () => {
  const probe = async (n: number) => { const out: number[] = []; for (let i = 0; i < n; i++) out.push((await send({ email: `member${i}@example.test`, request: key })).status); return out; };
  beforeEach(() => { for (let i = 0; i < 9; i++) db.tables.athletes.push({ id: `m${i}`, email: `member${i}@example.test`, name: 'M' }); });

  it('the sixth is refused in plain words and tells nothing, also for the right address; another request is not', async () => {
    expect(await probe(7)).toEqual([200, 200, 200, 200, 200, 429, 429]);
    const r = await send({ email: 'free@example.test', request: key });
    expect(r).toMatchObject({ status: 429, json: { error: 'too-many-corrections', message: expect.any(String) } });
    expect(row().email).toBe('noa@example.test');
    const other = uuid();
    db.tables.signup_requests.push({ id: other, email: 'o@example.test', status: 'pending', status_secret_hash: hashStatusSecret(SECRET) });
    expect((await send({ email: 'o2@example.test', request: { id: other, secret: SECRET } })).status).toBe(200);
    silent();
  });

  it('counted over all server processes', async () => {
    leases = new Set([1, 2, 3].map((n) => `signup-correction:${ID}:${n}`));
    expect(await probe(3)).toEqual([200, 200, 429]);
  });

  it('a wrong key uses none of its tries', async () => {
    for (let i = 0; i < 6; i++) await send({ email: 'x@example.test', request: { id: ID, secret: newStatusSecret() } });
    expect(await probe(5)).toEqual([200, 200, 200, 200, 200]);
  });

  it('after an hour it opens again', async () => {
    await probe(6);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_001);
    try { expect(await probe(1)).toEqual([200]); } finally { now.mockRestore(); }
  });
});

describe('the key does not fit', () => {
  it.each([
    ['a wrong secret', { id: 'OWN', secret: newStatusSecret() }], ['another id', { id: '22222222-2222-4222-8222-222222222222', secret: SECRET }],
    ['no secret', { id: 'OWN' }], ['not an id', { id: 'x', secret: SECRET }], ['null', null], ['a string', 'x'],
  ])('%s: one 404, nothing written, and no new request opened', async (_n, given) => {
    const request = given && typeof given === 'object' && given.id === 'OWN' ? { ...given, id: ID } : given;
    const before = JSON.stringify(db.tables.signup_requests);
    for (const email of ['noa@example.test', 'brand-new@example.test']) {
      expect(await send({ email, fullName: 'Evil', request })).toEqual({ status: 404, json: { error: 'not-found' } });
    }
    expect(JSON.stringify(db.tables.signup_requests)).toBe(before);
    silent();
  });

  it('before migration 189 nobody holds a key', async () => {
    db = make(REQUEST_COLS.filter((c) => c !== 'status_secret_hash'));
    expect((await send({ email: 'noa@example.test', request: key })).status).toBe(404);
  });
});

it('without a key the route is as before: the same address writes nothing, a new one opens a request with alerts', async () => {
  const before = JSON.stringify(row());
  expect((await send({ email: 'noa@example.test', fullName: 'Evil' })).json).toEqual({ ok: true, state: 'pending' });
  expect(JSON.stringify(row())).toBe(before);
  silent();
  const r = await send({ email: 'new@example.test', fullName: 'New' });
  expect(r.json.state).toBe('new');
  expect(push).toHaveBeenCalledTimes(1);
  // …and the key it hands out is the one that corrects it.
  current = r.json.request.id;
  expect((await send({ email: 'new2@example.test', request: r.json.request })).json.updated).toBe(true);
  expect(push).toHaveBeenCalledTimes(1);
});

describe('corrected to an address whose row nobody approved', () => {
  const at = (more: object) => { db.tables.athletes.push({ id: uuid(), email: 'row@example.test', name: 'Dana', status: 'invited', approved: false, is_academy: false, ...more }); };
  const fix = () => send({ email: 'row@example.test', request: key });
  it.each([false, null])('approved %s: corrected, as for an unknown address; no Apple ID stays on it and the row is untouched', async (approved) => {
    at({ approved });
    const before = structuredClone(db.tables.athletes);
    expect(await fix()).toEqual({ status: 200, json: { ok: true, state: 'pending', updated: true } });
    expect(row()).toMatchObject({ email: 'row@example.test', apple_sub: null, status: 'pending', status_grant_used_at: expect.any(String) });
    expect(row().athlete_id ?? null).toBeNull();
    expect(db.tables.athletes).toEqual(before);
    silent();
  });
  it('an academy applicant: that address already waits, nothing written', async () => {
    at({ is_academy: true });
    expect(await fix()).toEqual({ status: 409, json: { error: 'email-in-queue' } });
    expect(row()).toMatchObject({ email: 'noa@example.test', apple_sub: 'apple' });
  });
  it.each([['approved', { approved: true }], ['active', { status: 'active' }], ['removed', { status: 'removed' }]])('%s: "member", as before', async (_n, more) => {
    at(more);
    expect(await fix()).toEqual({ status: 200, json: { ok: true, state: 'member', updated: false } });
    expect(row().email).toBe('noa@example.test');
  });
  it('a database without the Apple column', async () => {
    const kept = db.tables;
    db = make(REQUEST_COLS.filter((c) => c !== 'apple_sub'));
    const { apple_sub: _gone, ...mine } = kept.signup_requests[0];
    db.tables.signup_requests.push(mine); db.tables.athletes.push({ id: uuid(), email: 'row@example.test', name: 'Dana', status: 'invited', approved: false, is_academy: false });
    expect((await fix()).json).toMatchObject({ updated: true });
  });
});
