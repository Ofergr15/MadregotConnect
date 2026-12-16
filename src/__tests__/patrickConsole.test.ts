import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'crypto';

/**
 * Patrick console (/api/patrick/**). Pinned: owner routes are admin-only from the
 * verified JWT (401 anonymous, 403 non-admin); worker routes need a bearer whose
 * SHA-256 is a live patrick_worker_keys row (401 otherwise, 503 if the table read
 * fails); answers must be an offered option and land once; bodies are capped.
 */

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: (req: Request) => resolveVerifiedCaller(req),
}));
vi.mock('@/lib/push', () => ({ subscriptionsForAthletes: async () => [] }));
const sent: Array<{ push: (l: string) => { title: string; body: string } }> = [];
vi.mock('@/lib/notifications/send', () => ({ sendNotification: async (_k: string, _r: unknown, p: never) => { sent.push(p); return {}; } }));

type Op = { table: string; calls: Array<[string, unknown[]]> };
let ops: Op[] = [];
let respond: (op: Op) => { data: unknown; error: unknown } = () => ({ data: [], error: null });
const has = (op: Op, m: string) => op.calls.some((c) => c[0] === m);

function chainFor(record: Op): unknown {
  return new Proxy({}, {
    get(_t, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (prop === 'then') return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(respond(record)).then(res, rej);
      if (prop === 'maybeSingle' || prop === 'single') {
        return () => { const { data, error } = respond(record); return Promise.resolve({ data: Array.isArray(data) ? data[0] ?? null : data, error }); };
      }
      return (...args: unknown[]) => { record.calls.push([prop as string, args]); return chainFor(record); };
    },
  });
}
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ from(table: string) { const r: Op = { table, calls: [] }; ops.push(r); return chainFor(r); } }),
}));

const admin = { email: 'a@x', isSuperUser: false, canApprove: true, isStaff: true, athleteId: 'aaaaaaaa-0000-0000-0000-000000000001', role: 'admin', roles: ['admin'], isCoreRunner: false };
const coach = { ...admin, role: 'coach', roles: ['coach'] };
const owner = { ...admin, isSuperUser: true };
const SECRET = 'f'.repeat(64);
const HASH = createHash('sha256').update(SECRET).digest('hex');

const req = (url: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://x${url}`, body === undefined ? { headers } : { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

beforeEach(() => {
  ops = [];
  respond = () => ({ data: [], error: null });
  resolveVerifiedCaller.mockReset();
});

describe('owner gate', () => {
  it('no token → 401', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: new Response('{}', { status: 401 }), caller: {} });
    const { GET } = await import('@/app/api/patrick/state/route');
    expect((await GET(req('/api/patrick/state'))).status).toBe(401);
  });
  it('non-admin (coach) → 403 on every owner route, before any DB read', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: coach });
    const routes = [
      (await import('@/app/api/patrick/state/route')).GET(req('/api/patrick/state')),
      (await import('@/app/api/patrick/messages/route')).GET(req('/api/patrick/messages')),
      (await import('@/app/api/patrick/inbox/route')).POST(req('/api/patrick/inbox', { text: 'hi' })),
      (await import('@/app/api/patrick/answer/route')).POST(req('/api/patrick/answer', { id: 1, option: 'A' })),
    ];
    for (const r of await Promise.all(routes)) expect(r.status).toBe(403);
    expect(ops).toHaveLength(0);
  });
  it('admin who is not the super user → 403 on every owner route', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: admin });
    const routes = [
      (await import('@/app/api/patrick/state/route')).GET(req('/api/patrick/state')),
      (await import('@/app/api/patrick/messages/route')).GET(req('/api/patrick/messages')),
      (await import('@/app/api/patrick/inbox/route')).POST(req('/api/patrick/inbox', { text: 'hi' })),
      (await import('@/app/api/patrick/answer/route')).POST(req('/api/patrick/answer', { id: 1, option: 'A' })),
    ];
    for (const r of await Promise.all(routes)) expect(r.status).toBe(403);
    expect(ops).toHaveLength(0);
  });
  it('owner (super user) reads state', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: owner });
    const { GET } = await import('@/app/api/patrick/state/route');
    expect((await GET(req('/api/patrick/state'))).status).toBe(200);
  });
});

describe('worker key', () => {
  const auth = (s: string) => ({ authorization: `Bearer ${s}` });
  it('no bearer → 401', async () => {
    const { POST } = await import('@/app/api/patrick/worker/claim/route');
    expect((await POST(req('/api/patrick/worker/claim', {}))).status).toBe(401);
  });
  it('no matching key row → 401', async () => {
    respond = () => ({ data: null, error: null });
    const { POST } = await import('@/app/api/patrick/worker/claim/route');
    expect((await POST(req('/api/patrick/worker/claim', {}, auth('a'.repeat(64))))).status).toBe(401);
  });
  it('key table unreadable → 503', async () => {
    respond = () => ({ data: null, error: { message: 'relation does not exist' } });
    const { POST } = await import('@/app/api/patrick/worker/say/route');
    expect((await POST(req('/api/patrick/worker/say', { kind: 'text', body: 'x' }, auth(SECRET)))).status).toBe(503);
  });
  it('live key → hashed lookup, not the raw secret', async () => {
    respond = (op) => (op.table === 'patrick_worker_keys' ? { data: { key_sha256: HASH }, error: null } : { data: { id: 7 }, error: null });
    const { POST } = await import('@/app/api/patrick/worker/say/route');
    const r = await POST(req('/api/patrick/worker/say', { kind: 'text', body: 'hello' }, auth(SECRET)));
    expect(r.status).toBe(200);
    const keyOp = ops.find((o) => o.table === 'patrick_worker_keys')!;
    expect(JSON.stringify(keyOp.calls)).toContain(HASH);
    expect(JSON.stringify(keyOp.calls)).not.toContain(SECRET);
    expect(has(keyOp, 'is')).toBe(true); // revoked_at IS NULL
  });
});

describe('answer validation', () => {
  const q = { id: 5, kind: 'question', dir: 'out', options: ['A', 'B'], answer: null as string | null };
  beforeEach(() => resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: owner }));
  it('option not offered → 400', async () => {
    respond = () => ({ data: q, error: null });
    const { POST } = await import('@/app/api/patrick/answer/route');
    expect((await POST(req('/api/patrick/answer', { id: 5, option: 'C' }))).status).toBe(400);
  });
  it('already answered → 409', async () => {
    respond = () => ({ data: { ...q, answer: 'A' }, error: null });
    const { POST } = await import('@/app/api/patrick/answer/route');
    expect((await POST(req('/api/patrick/answer', { id: 5, option: 'B' }))).status).toBe(409);
  });
  it('lost race (conditional update hits 0 rows) → 409', async () => {
    respond = (op) => (has(op, 'update') ? { data: [], error: null } : { data: q, error: null });
    const { POST } = await import('@/app/api/patrick/answer/route');
    expect((await POST(req('/api/patrick/answer', { id: 5, option: 'A' }))).status).toBe(409);
  });
  it('valid → 200 and the update is conditional on answer IS NULL', async () => {
    respond = (op) => (has(op, 'update') ? { data: [{ id: 5 }], error: null } : { data: q, error: null });
    const { POST } = await import('@/app/api/patrick/answer/route');
    expect((await POST(req('/api/patrick/answer', { id: 5, option: 'A' }))).status).toBe(200);
    const up = ops.find((o) => has(o, 'update'))!;
    expect(up.calls.some((c) => c[0] === 'is' && c[1][0] === 'answer' && c[1][1] === null)).toBe(true);
  });
});

describe('length caps and JSON only', () => {
  beforeEach(() => resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: owner }));
  it('inbox: 4001 chars → 400, empty → 400, non-JSON → 415', async () => {
    const { POST } = await import('@/app/api/patrick/inbox/route');
    expect((await POST(req('/api/patrick/inbox', { text: 'x'.repeat(4001) }))).status).toBe(400);
    expect((await POST(req('/api/patrick/inbox', { text: '  ' }))).status).toBe(400);
    const plain = new Request('http://x/api/patrick/inbox', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hi' });
    expect((await POST(plain)).status).toBe(415);
  });
  it('inbox: 4000 chars → 200', async () => {
    respond = () => ({ data: { id: 1 }, error: null });
    const { POST } = await import('@/app/api/patrick/inbox/route');
    expect((await POST(req('/api/patrick/inbox', { text: 'x'.repeat(4000) }))).status).toBe(200);
  });
});

describe('validateOut / shouldPush', () => {
  it('question needs offered default and 2+ options', async () => {
    const { validateOut } = await import('@/lib/patrick/core');
    expect(validateOut({ kind: 'question', body: 'q', options: ['A'] })).toBeTypeOf('string');
    expect(validateOut({ kind: 'question', body: 'q', options: ['A', 'B'], def: 'C' })).toBeTypeOf('string');
    expect(validateOut({ kind: 'question', body: 'q', options: ['A', 'B'] })).toMatchObject({ def: 'A' });
    expect(validateOut({ kind: 'exec', body: 'q' })).toBeTypeOf('string');
  });
  it('quiet 23:30–07:30 Israel except P0; plain text never pushes', async () => {
    const { shouldPush } = await import('@/lib/patrick/core');
    const night = Date.UTC(2026, 11, 15, 23, 0); // 01:00 Israel
    const day = Date.UTC(2026, 11, 15, 10, 0);
    expect(shouldPush({ kind: 'question', priority: null, go: false }, night)).toBe(false);
    expect(shouldPush({ kind: 'question', priority: null, go: false }, day)).toBe(true);
    expect(shouldPush({ kind: 'report', priority: 'P0', go: false }, night)).toBe(true);
    expect(shouldPush({ kind: 'report', priority: null, go: true }, day)).toBe(true);
    expect(shouldPush({ kind: 'text', priority: null, go: false }, day)).toBe(false);
  });
});

describe('server-driven layout', () => {
  it('keeps only the fixed card types and safe keys', async () => {
    const { readLayout } = await import('@/lib/patrick/layout');
    expect(readLayout([
      { type: 'list', title: 'now', key: 'now' },
      { type: 'html', title: 'x', key: 'now' },
      { type: 'text', title: 'x', key: '__proto__.polluted' },
      { type: 'trend', title: 't', key: 'progress.trend' },
      { type: 'stats', key: 'a[0]' },
    ])).toEqual([{ type: 'list', title: 'now', key: 'now' }, { type: 'trend', title: 't', key: 'progress.trend' }]);
    expect(readLayout('nope')).toBeNull();
  });
  it('pick reads own properties only', async () => {
    const { pick } = await import('@/lib/patrick/layout');
    expect(pick({ a: { b: 2 } }, 'a.b')).toBe(2);
    expect(pick({}, 'toString')).toBeUndefined();
    expect(pick({ a: 1 }, 'a.b')).toBeUndefined();
  });
});

describe('worker say: rate cap and fixed push text', () => {
  const auth = { authorization: `Bearer ${SECRET}` };
  it('10 out rows in the last minute → 429, nothing inserted', async () => {
    respond = (op) => (op.table === 'patrick_worker_keys' ? { data: { key_sha256: HASH }, error: null } : ({ data: null, error: null, count: 10 } as never));
    const { POST } = await import('@/app/api/patrick/worker/say/route');
    expect((await POST(req('/api/patrick/worker/say', { kind: 'text', body: 'x' }, auth))).status).toBe(429);
    expect(ops.some((o) => has(o, 'insert'))).toBe(false);
  });
  it('a question push carries fixed text, never the message', async () => {
    sent.length = 0;
    respond = (op) => (op.table === 'patrick_worker_keys' ? { data: { key_sha256: HASH }, error: null } : ({ data: { id: 3 }, error: null, count: 0 } as never));
    const { POST } = await import('@/app/api/patrick/worker/say/route');
    const { shouldPush, PUSH_BODY_HE, PUSH_BODY_EN } = await import('@/lib/patrick/core');
    const r = await POST(req('/api/patrick/worker/say', { kind: 'question', body: 'SECRET PLAN', options: ['A', 'B'], priority: 'P0' }, auth));
    expect(r.status).toBe(200);
    expect(shouldPush({ kind: 'question', priority: 'P0', go: false })).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].push('he').body).toBe(PUSH_BODY_HE);
    expect(sent[0].push('en').body).toBe(PUSH_BODY_EN);
    expect(JSON.stringify([sent[0].push('he'), sent[0].push('en')])).not.toContain('SECRET PLAN');
  });
});

describe('worker snapshot prune', () => {
  it('deletes rows of that kind older than the 50th newest', async () => {
    respond = (op) => (op.table === 'patrick_worker_keys' ? { data: { key_sha256: HASH }, error: null }
      : has(op, 'range') ? { data: [{ id: 900 }], error: null } : { data: null, error: null });
    const { POST } = await import('@/app/api/patrick/worker/snapshot/route');
    const r = await POST(req('/api/patrick/worker/snapshot', { kind: 'team', payload: [] }, { authorization: `Bearer ${SECRET}` }));
    expect(r.status).toBe(200);
    const del = ops.find((o) => has(o, 'delete'))!;
    expect(del.calls).toEqual(expect.arrayContaining([['eq', ['kind', 'team']], ['lt', ['id', 900]]]));
  });
});

import { takePatrickReturn, PATRICK_RETURN_KEY } from '@/lib/patrick/return';
describe('patrick return-after-sign-in', () => {
  const mk = (v: string | null) => { const m = new Map<string, string>(); if (v !== null) m.set(PATRICK_RETURN_KEY, v); return { m, s: { getItem: (k: string) => m.get(k) ?? null, removeItem: (k: string) => { m.delete(k); } } }; };
  it('fresh key returns once and is consumed', () => { const { m, s } = mk('1000'); expect(takePatrickReturn(1000 + 60_000, s)).toBe(true); expect(m.size).toBe(0); expect(takePatrickReturn(1000 + 60_000, s)).toBe(false); });
  it('stale key is consumed but does not redirect', () => { const { m, s } = mk('1000'); expect(takePatrickReturn(1000 + 11 * 60_000, s)).toBe(false); expect(m.size).toBe(0); });
  it('no key / garbage / no storage', () => { expect(takePatrickReturn(5, mk(null).s)).toBe(false); expect(takePatrickReturn(5, mk('x').s)).toBe(false); expect(takePatrickReturn(5, null)).toBe(false); });
});

import { shouldReturnToPatrick, PATRICK_APP_KEY } from '@/lib/patrick/return';
describe('patrick home-screen container', () => {
  const st = (kv: Record<string, string>) => ({ getItem: (k: string) => kv[k] ?? null, removeItem: (k: string) => { delete kv[k]; } });
  it('standalone + sticky mark → always back to patrick, mark kept', () => {
    const kv = { [PATRICK_APP_KEY]: '1' }; const s = st(kv);
    expect(shouldReturnToPatrick({ standalone: true }, s)).toBe(true);
    expect(shouldReturnToPatrick({ standalone: true }, s)).toBe(true);
  });
  it('sticky mark in a browser tab does not hijack', () => { expect(shouldReturnToPatrick({ standalone: false, now: 5 }, st({ [PATRICK_APP_KEY]: '1' }))).toBe(false); });
  it('club app container (no mark) stays', () => { expect(shouldReturnToPatrick({ standalone: true, now: 5 }, st({}))).toBe(false); });
});
