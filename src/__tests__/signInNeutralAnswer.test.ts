// `signin_neutral_answer`: a typed address gets one answer, whether the club has it or not. Off = as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const KNOWN = 'known@example.test', CLOSED = 'closed@example.test', NOBODY = 'nobody@example.test', TOKEN = 'tok_abcdefgh1234';
const SCHEMA = {
  athletes: ['id', 'email', 'name', 'group_id', 'status', 'approved', 'role', 'is_academy', 'invite_token'],
  login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
};
let db = createMemoryDb({ schema: SCHEMA, defaults: { login_codes: () => ({ attempts: 0 }) } });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
let later: Array<() => Promise<unknown>> = [];
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (f: () => Promise<unknown>) => { later.push(f); } }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => true, deviceFromUa: () => 'test' }));
vi.mock('@/lib/auth/member-session', () => ({ mintMemberSession: async (_d: unknown, m: { id: string; email: string }) => ({ ok: true, body: { ok: true, email: m.email, athleteId: m.id, session: { access_token: 'a', refresh_token: 'r' } } }) }));
const mailed: Array<{ email: string; code: string }> = [];
const told: string[] = [];
let mail: object = { ok: true, status: 'sent' };
vi.mock('@/lib/email', () => ({
  notifyLoginCode: async (m: { email: string; code: string }) => { mailed.push(m); return mail; },
  notifyAccountClosed: async (m: { email: string }) => { told.push(m.email); return mail; },
}));
const { POST } = await import('@/app/api/auth/email-code/route');
const { NO_SOONER_MS } = await import('@/lib/auth/neutral-answer');

const ask = async (body: object) => {
  const from = Date.now();
  const res = await POST(new Request('http://x/api/auth/email-code', { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, text: await res.text(), headers: [...res.headers], took: Date.now() - from };
};
const same = (r: Awaited<ReturnType<typeof ask>>) => ({ status: r.status, text: r.text, headers: r.headers });
const send = (email: string) => ask({ action: 'send', email });
const verify = (email: string, code: string) => ask({ action: 'verify', email, code });
const finish = async () => { const jobs = later; later = []; for (const f of jobs) await f(); };
const turn = (scope_type: string, scope_id: string) => { db.tables.feature_enablements = [{ feature: 'signin_neutral_answer', scope_type, scope_id, enabled: true }]; };
const put = (email: string, n: number, attempts = 0) => { for (let i = 0; i < n; i++) db.tables.login_codes.push({ id: `${email}${i}`, email, code_hash: 'x', attempts, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60_000).toISOString() }); };

beforeEach(() => {
  db = createMemoryDb({ schema: SCHEMA, defaults: { login_codes: () => ({ attempts: 0 }) } });
  vi.stubEnv('ENCRYPTION_KEY', 'k'.repeat(40));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  later = []; mailed.length = 0; told.length = 0; mail = { ok: true, status: 'sent' };
  db.tables.athletes.push(
    { id: 'a1', email: KNOWN, name: 'Synthetic One', status: 'active', approved: true, invite_token: TOKEN },
    { id: 'a2', email: CLOSED, name: 'Synthetic Two', status: 'removed', approved: true },
  );
  turn('club', '*');
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('send', () => {
  const states: Array<[string, () => void]> = [
    ['all is well', () => {}],
    ['the mail is refused', () => { mail = { ok: false, status: 'refused', code: 'x' }; }],
    ['it got its share of codes', () => put(KNOWN, 20)],
    ['the server has no key', () => { vi.stubEnv('ENCRYPTION_KEY', ''); }],
    ['there is no table of codes', () => { delete (db.tables as Record<string, unknown>).login_codes; }],
  ];
  it.each(states)('one answer for every address when %s, before anything is looked up', async (_when, given) => {
    given();
    const reads: string[] = [];
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => { reads.push(t); return from(t); }) as never;
    const answers = [await send(KNOWN), await send(CLOSED), await send(NOBODY)].map(same);
    expect(answers[0]).toMatchObject({ status: 200, text: '{"ok":true,"neutral":true}' });
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(new Set(reads)).toEqual(new Set(['feature_enablements']));
    expect(mailed).toEqual([]);
    await expect(finish()).resolves.toBeUndefined();
  });

  it('the work is done after the answer: the member gets the code, a closed account its mail, a stranger nothing', async () => {
    for (const e of [KNOWN, CLOSED, NOBODY]) await send(e);
    await finish();
    expect(mailed.map((m) => m.email)).toEqual([KNOWN]);
    expect(told).toEqual([CLOSED]);
    expect(await verify(KNOWN, mailed[0].code)).toMatchObject({ status: 200 });
  });

  it('an address that is not one is refused as before', async () => expect(await send('nothing')).toMatchObject({ status: 400 }));
});

describe('a code that is not right', () => {
  it.each<[string, () => void]>([
    ['wrong', () => put(KNOWN, 1)],
    ['used up', () => put(KNOWN, 1, 99)],
    ['never sent', () => {}],
  ])('%s: the answer of an address nobody has, and no sooner', async (_what, given) => {
    given();
    const [a, b] = [await verify(KNOWN, '000000'), await verify(NOBODY, '000000')];
    expect(same(a)).toEqual(same(b));
    expect(a).toMatchObject({ status: 401, text: '{"error":"expired"}' });
    for (const r of [a, b]) expect(r.took).toBeGreaterThanOrEqual(NO_SOONER_MS - 20);
  });
});

describe('as before', () => {
  it.each<[string, () => void]>([
    ['off', () => { db.tables.feature_enablements = []; }],
    ['on for one person only', () => turn('athlete', 'a1')],
    ['the switch was not read', () => { delete (db.tables as Record<string, unknown>).feature_enablements; }],
  ])('%s', async (_why, given) => {
    given(); put(KNOWN, 1);
    expect(await send(KNOWN)).toMatchObject({ status: 200, text: '{"ok":true}' });
    expect(mailed).toHaveLength(1);
    expect(later).toEqual([]);
    expect(JSON.parse((await verify(KNOWN, '000000')).text)).toMatchObject({ error: 'wrong-code' });
    mail = { ok: false, status: 'refused', code: 'x' };
    expect(await send(KNOWN)).toMatchObject({ status: 502 });
  });

  it('by a join link, also while it is on', async () => {
    put(KNOWN, 20);
    expect(await ask({ action: 'send', token: TOKEN })).toMatchObject({ status: 429 });
  });
});
