// Who gets in with a mailed code today (every new sign-in switch off), first time and again, from "send" to the session.
// The real route and the real session maker on an in-memory database; only the mail and Supabase Auth are played. Synthetic people.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const SCHEMA = {
  athletes: ['id', 'email', 'name', 'group_id', 'status', 'approved', 'role', 'is_academy'],
  coaches: ['id', 'email', 'name', 'role'],
  login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
};
const ME = 'runner@example.test';
const OTHER = 'other@example.test';
const START = Date.parse('2026-12-28T08:00:00Z');
let rowNo = 0;
let db = createMemoryDb({ schema: SCHEMA });
const mails: Array<{ kind: 'code' | 'closed'; email: string; code?: string }> = [];

/** Supabase Auth: accounts by address, a session for each sign-in, and a list of what was asked of it. */
const auth = { users: [] as Array<{ id: string; email: string; user_metadata: object }>, asked: [] as string[], made: 0 };
const admin = {
  createUser: async ({ email, user_metadata }: { email: string; user_metadata: object }) => {
    if (auth.users.some((u) => u.email === email)) return { data: { user: null }, error: { message: 'User already registered' } };
    const user = { id: `u${auth.users.length + 1}`, email, user_metadata };
    auth.users.push(user);
    return { data: { user }, error: null };
  },
  listUsers: async () => ({ data: { users: auth.users }, error: null }),
  updateUserById: async (_id: string, change: object) => { auth.asked.push(...Object.keys(change)); return { data: {}, error: null }; },
  generateLink: async ({ email }: { email: string }) => ({ data: { properties: { hashed_token: email } }, error: null }),
  signOut: async () => { auth.asked.push('signOut'); return { error: null }; },
};
const verifyOtp = async ({ token_hash }: { token_hash: string }) => {
  const n = ++auth.made;
  const user = auth.users.find((u) => u.email === token_hash)!;
  return { data: { user, session: { access_token: `at-${n}`, refresh_token: `rt-${n}`, expires_in: 3600, token_type: 'bearer', expires_at: 1, user } }, error: null };
};
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t: string) => db.client.from(t), auth: { admin, verifyOtp } }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/onboarding/events', async (orig) => ({ ...(await orig<object>()), recordOnbEvent: async () => undefined }));
vi.mock('@/lib/email', () => ({
  notifyLoginCode: async (m: { email: string; code: string }) => { mails.push({ kind: 'code', email: m.email, code: m.code }); return { ok: true, status: 'sent' }; },
  notifyAccountClosed: async (m: { email: string }) => { mails.push({ kind: 'closed', email: m.email }); return { ok: true, status: 'sent' }; },
}));
const { POST } = await import('@/app/api/auth/email-code/route');

const ask = async (body: object) => {
  const res = await POST(new Request('http://x/api/auth/email-code', { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
const send = (email = ME) => ask({ action: 'send', email });
const verify = (code: string, email = ME) => ask({ action: 'verify', email, code });
/** Sends, and gives back the code from the mail. */
const mailed = async (email = ME) => { expect((await send(email)).status).toBe(200); return mails[mails.length - 1].code!; };
/** Six digits that are none of these. */
const notThese = (...codes: string[]) => ['000000', '111111', '222222', '333333'].find((c) => !codes.includes(c))!;
const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);
const add = (over: object = {}) => {
  const row = { id: 'a1', email: ME, name: 'Synthetic One', group_id: 'g1', status: 'active', approved: true, role: 'runner', is_academy: false, ...over };
  db.tables.athletes.push(row);
  return row;
};
const row = () => db.tables.athletes[0];
const OK = { status: 200, body: { ok: true } };
const EXPIRED = { status: 401, body: { error: 'expired' } };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service');
  for (const m of ['error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  mails.length = 0;
  Object.assign(auth, { users: [], asked: [], made: 0 });
  // The database stamps each code: never two at one moment, as in life.
  db = createMemoryDb({ schema: SCHEMA, defaults: { login_codes: () => ({ attempts: 0, created_at: new Date(Date.now() + (++rowNo % 900)).toISOString() }) } });
  rowNo = 0;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('gets in', () => {
  it.each([
    ['a member', {}],
    ['a member of the academy', { is_academy: true }],
    ['a member with no pack and no name', { group_id: null, name: null }],
    ['a coach', { role: 'coach' }],
    ['an admin', { role: 'admin' }],
  ])('%s: the answer has exactly the fields every app version reads', async (_n, over) => {
    const who = add(over);
    expect(await verify(await mailed())).toEqual({
      status: 200,
      body: {
        ok: true, email: ME, name: who.name, athleteId: 'a1', groupId: who.group_id, role: who.role, isAcademy: who.is_academy,
        session: { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600, token_type: 'bearer' },
      },
    });
    expect(row()).toEqual(who);
  });

  it('somebody staff invited: in, and active from now on', async () => {
    add({ status: 'invited' });
    expect((await verify(await mailed())).status).toBe(200);
    expect(row().status).toBe('active');
  });

  it('again on a new phone: a session of its own, on the same account, and the first phone is not signed out', async () => {
    add();
    const first = await verify(await mailed());
    later(60 * 24 * 30);
    const second = await verify(await mailed());
    expect([first.body.session.refresh_token, second.body.session.refresh_token]).toEqual(['rt-1', 'rt-2']);
    expect(second.body.athleteId).toBe(first.body.athleteId);
    expect(auth.users).toHaveLength(1);
    // A changed password or a sign-out here would end the session of the first phone.
    expect(auth.asked.filter((a) => a === 'password' || a === 'signOut')).toEqual([]);
  });

  it('removed, and then brought back by staff: out, and in again with a new code', async () => {
    add({ status: 'removed' });
    expect(await send()).toEqual(OK);
    expect(mails).toEqual([{ kind: 'closed', email: ME }]);
    row().status = 'active';
    later(1);
    expect((await verify(await mailed())).status).toBe(200);
  });

  it('typed with spaces and capitals, the code with a space in it', async () => {
    add();
    expect(await send('  Runner@Example.TEST ')).toEqual(OK);
    const code = mails[0].code!;
    expect((await verify(`${code.slice(0, 3)} ${code.slice(3)}`, ' RUNNER@example.test')).status).toBe(200);
  });
});

describe('does not get in', () => {
  it.each<[string, object | null]>([
    ['waiting for approval', { approved: false }],
    ['waiting, never active', { approved: false, status: 'invited' }],
    ['active, but "approved" was never filled in (gap 8)', { approved: null }],
    ['a member with no address in the club (gap 3)', { email: null }],
    ['a stranger', null],
  ])('%s: the answer a member gets, no mail and no code', async (_n, over) => {
    if (over) add(over);
    expect(await send()).toEqual(OK);
    expect(mails).toEqual([]);
    expect(db.tables.login_codes).toEqual([]);
    expect(await verify('123456')).toEqual(EXPIRED);
    expect(auth.made).toBe(0);
  });

  it('a coach who is only in the list of coaches (gap 8): the same', async () => {
    db.tables.coaches.push({ id: 'c1', email: ME, name: 'Synthetic Coach', role: 'coach' });
    expect(await send()).toEqual(OK);
    expect(mails).toEqual([]);
  });

  it.each(['removed', 'disconnected'])('%s: told why by mail only, at most 3 times in 15 minutes, and no code opens', async (status) => {
    add({ status });
    for (let i = 0; i < 5; i++) expect(await send()).toEqual(OK);
    expect(mails.map((m) => m.kind)).toEqual(['closed', 'closed', 'closed']);
    expect(await verify('123456')).toEqual(EXPIRED);
    expect(auth.made).toBe(0);
  });

  it.each([['removed', { status: 'removed' }], ['no longer approved', { approved: false }]])('%s after the code was mailed: the code opens nothing', async (_n, change) => {
    add();
    const code = await mailed();
    Object.assign(row(), change);
    expect(await verify(code)).toEqual(EXPIRED);
    expect(auth.made).toBe(0);
  });
});

describe('the code', () => {
  it('works up to 10 minutes, not after; a new one then does', async () => {
    add();
    const first = await mailed();
    later(11);
    expect(await verify(first)).toEqual(EXPIRED);
    const next = await mailed();
    later(9);
    expect((await verify(next)).status).toBe(200);
  });

  it('asked for twice: the first mail works, and then neither works again', async () => {
    add();
    const first = await mailed();
    later(1);
    const second = await mailed();
    expect((await verify(first)).status).toBe(200);
    expect(await verify(first)).toEqual(EXPIRED);
    expect(await verify(second)).toEqual(EXPIRED);
    expect(auth.made).toBe(1);
  });

  it('asked for twice, and the first one is over: the second works', async () => {
    add();
    const first = await mailed();
    later(8);
    const second = await mailed();
    later(3);
    if (first !== second) expect((await verify(first)).status).toBe(401);
    expect((await verify(second)).status).toBe(200);
  });

  it('a 4th send in 15 minutes is refused, and the codes already mailed still open (gap 6)', async () => {
    add();
    const codes = [await mailed(), await mailed(), await mailed()];
    expect(await send()).toEqual({ status: 429, body: { error: 'too-many' } });
    expect(mails).toHaveLength(3);
    expect((await verify(codes[0])).status).toBe(200);
    later(16);
    expect((await send()).status).toBe(200);
  });

  it('wrong: the tries left are counted down; after 5 the right one is refused too, and a new code works', async () => {
    add();
    const code = await mailed();
    const wrong = notThese(code);
    for (const left of [4, 3, 2, 1, 0]) expect(await verify(wrong)).toEqual({ status: 401, body: { error: 'wrong-code', left } });
    expect(await verify(code)).toEqual(EXPIRED);
    later(1);
    expect((await verify(await mailed())).status).toBe(200);
  });

  it('is for one address: the code of one member does not open another', async () => {
    add();
    add({ id: 'a2', email: OTHER });
    const mine = await mailed();
    later(1);
    const theirs = await mailed(OTHER);
    if (mine === theirs) return;
    expect((await verify(mine, OTHER)).body.error).toBe('wrong-code');
    expect((await verify(theirs, OTHER)).body.athleteId).toBe('a2');
    expect((await verify(mine)).body.athleteId).toBe('a1');
  });
});

describe('the refusals an app already on phones reads', () => {
  it('not an address, too short a code, no such action, a body that is not JSON', async () => {
    add();
    expect(await send('runner')).toEqual({ status: 400, body: { error: 'invalid-email' } });
    expect(await verify('12345')).toEqual({ status: 400, body: { error: 'bad-code' } });
    expect(await ask({ email: ME })).toEqual({ status: 400, body: { error: 'bad-action' } });
    const res = await POST(new Request('http://x/api/auth/email-code', { method: 'POST', body: 'not json' }));
    expect([res.status, await res.json()]).toEqual([400, { error: 'invalid-email' }]);
  });
});
