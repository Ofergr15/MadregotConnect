// A code is asked for by somebody who cannot sign in yet: a mail says why none comes, and the answer is the same for all.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

const SCHEMA = {
  athletes: ['id', 'email', 'name', 'group_id', 'status', 'approved', 'role', 'is_academy', 'invite_token'],
  signup_requests: ['id', 'email', 'status', 'full_name', 'phone', 'created_at', 'athlete_id', 'intake', 'status_secret_hash'],
  academy_candidates: ['id', 'athlete_id', 'archived_at'],
  login_codes: ['id', 'email', 'code_hash', 'expires_at', 'attempts', 'created_at'],
  onboarding_events: ['id', 'step', 'meta', 'app_version', 'created_at'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
};
let db = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/onboarding/events', () => ({ recordOnbEvent: async () => true, deviceFromUa: () => 'test' }));
const waiting: Array<{ email: string; name: string | null }> = [];
const notJoined: string[] = [];
const codes: string[] = [];
const closed: string[] = [];
let mail: object = { ok: true, status: 'sent' };
vi.mock('@/lib/email', () => ({
  notifyStillWaiting: async (m: { email: string; name: string | null }) => { waiting.push(m); return mail; },
  notifyNotJoined: async (m: { email: string }) => { notJoined.push(m.email); return mail; },
  notifyLoginCode: async (m: { email: string }) => { codes.push(m.email); return mail; },
  notifyAccountClosed: async (m: { email: string }) => { closed.push(m.email); return mail; },
}));
const { POST } = await import('@/app/api/auth/email-code/route');

const DANA = 'dana@example.test';
const ask = async (body: object) => {
  const res = await POST(new Request('http://x/api/auth/email-code', { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
const send = (email = DANA) => ask({ action: 'send', email });
const athlete = (over: object) => ({ id: 'a1', email: DANA, name: 'Dana', group_id: null, status: 'invited', approved: false, role: 'runner', is_academy: false, invite_token: null, ...over });
const request = (over: object = {}) => ({ id: 'r1', email: DANA, status: 'pending', full_name: 'דנה לוי', phone: null, created_at: new Date().toISOString(), athlete_id: null, intake: null, status_secret_hash: null, ...over });
const given = (tables: Record<string, unknown[]>) => {
  db = createMemoryDb({ schema: SCHEMA, defaults: { login_codes: () => ({ id: crypto.randomUUID(), attempts: 0, created_at: new Date().toISOString() }), onboarding_events: () => ({ id: crypto.randomUUID(), created_at: new Date().toISOString() }) } });
  for (const t of Object.keys(SCHEMA)) db.tables[t] = (tables[t] ?? []) as never;
};

beforeEach(() => {
  process.env.ENCRYPTION_KEY = 'k'.repeat(40);
  waiting.length = notJoined.length = codes.length = closed.length = 0;
  mail = { ok: true, status: 'sent' };
});

describe('who waits is told by mail', () => {
  it.each<[string, Record<string, unknown[]>, string]>([
    ['a request from the form', { signup_requests: [request()] }, 'דנה לוי'],
    ['an account that waits with its request', { athletes: [athlete({})], signup_requests: [request({ athlete_id: 'a1' })] }, 'Dana'],
    ['an applicant of the academy', { athletes: [athlete({ is_academy: true })], academy_candidates: [{ id: 'c1', athlete_id: 'a1', archived_at: null }] }, 'Dana'],
  ])('%s', async (_who, tables, name) => {
    given(tables);
    expect(await send()).toEqual({ status: 200, body: { ok: true } });
    expect(waiting).toMatchObject([{ email: DANA, name }]);
    expect(codes).toEqual([]);
  });
});

describe('nobody else is', () => {
  it.each<[string, Record<string, unknown[]>]>([
    ['declined', { signup_requests: [request({ status: 'rejected' })] }],
    ['in the academy archive', { athletes: [athlete({ is_academy: true })], academy_candidates: [{ id: 'c1', athlete_id: 'a1', archived_at: '2026-12-01' }] }],
    ['opened by staff, with no request', { athletes: [athlete({})] }],
    ['a closed account', { athletes: [athlete({ approved: true, status: 'removed' })] }],
  ])('%s', async (_who, tables) => {
    given(tables);
    expect(await send()).toEqual({ status: 200, body: { ok: true } });
    expect([waiting, notJoined, codes]).toEqual([[], [], []]);
  });

  it('a member gets the code alone', async () => {
    given({ athletes: [athlete({ approved: true, status: 'active' })] });
    await send();
    expect(codes).toEqual([DANA]);
    expect(waiting).toEqual([]);
  });
});

it('one mail a quarter of an hour, three a day', async () => {
  given({ signup_requests: [request()] });
  await send(); await send();
  expect(waiting).toHaveLength(1);
  const back = (min: number) => { for (const r of db.tables.login_codes as Array<{ created_at: string }>) r.created_at = new Date(Date.parse(r.created_at) - min * 60_000).toISOString(); };
  for (let i = 0; i < 4; i += 1) { back(20); await send(); }
  expect(waiting).toHaveLength(3);
});

it('the row that counts the mail opens nothing, and the code after the approval works at once', async () => {
  given({ signup_requests: [request()] });
  await send();
  expect(await ask({ action: 'verify', email: DANA, code: '000000' })).toMatchObject({ status: 401, body: { error: 'expired' } });
  db.tables.athletes = [athlete({ approved: true, status: 'active' })] as never;
  await send();
  expect(codes).toEqual([DANA]);
});

it('the answer is the same when the mail fails or nothing could be read', async () => {
  given({ signup_requests: [request()] });
  mail = { ok: false, status: 'refused', code: 'x' };
  expect(await send()).toEqual({ status: 200, body: { ok: true } });
  given({ signup_requests: [request()] });
  delete (db.tables as Record<string, unknown>).signup_requests;
  expect(await send()).toEqual({ status: 200, body: { ok: true } });
  expect(waiting).toHaveLength(1);
});

describe('an address nobody joined with', () => {
  it('is sent the way to the form, three times a day at most, with the answer everybody gets', async () => {
    given({});
    for (let i = 0; i < 5; i += 1) expect(await send()).toEqual({ status: 200, body: { ok: true } });
    expect(notJoined).toEqual([DANA, DANA, DANA]);
    expect([waiting, codes]).toEqual([[], []]);
    expect(JSON.stringify(db.tables.onboarding_events)).not.toContain(DANA);
  });

  it('thirty strange addresses an hour, and a member still gets a code', async () => {
    given({ athletes: [athlete({ approved: true, status: 'active' })] });
    for (let i = 0; i < 35; i += 1) await send(`x${i}@example.test`);
    expect(notJoined).toHaveLength(30);
    await send();
    expect(codes).toEqual([DANA]);
  });

  it('not counted = not mailed', async () => {
    given({});
    delete (db.tables as Record<string, unknown>).onboarding_events;
    await send();
    expect(notJoined).toEqual([]);
  });
});
