import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T111: the champions and inbox routes answer a failure with a fixed message and a
 * `code`, never Supabase's own text (which names tables, columns, filters and ids).
 * Before: GET /api/notifications/inbox and GET /api/records/champions put
 * `err.message` in the body; GET /api/club/champions had no catch, so a rethrown
 * PostgrestError left as Next's bare 500 with no body contract. The real handlers run;
 * only the DB, the session gate and the failing reader are faked. Synthetic data only.
 */

const ME = '11111111-1111-4111-8111-111111111111';
const LEAK = 'column athletes.secret_col does not exist (filter id=eq.11111111)';
const pgError = { message: LEAK, code: '42703', details: 'Perhaps you meant athletes.secret', hint: null };

// Every query fails with a PostgREST-shaped error (not a missing-column one for the inbox's
// fallback: a different code, so its retry does not swallow it).
function failingBuilder() {
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'in', 'is', 'or', 'not', 'gte', 'lt', 'lte', 'order', 'limit', 'range', 'returns']) b[m] = () => b;
  const fail = { data: null, error: { ...pgError, code: 'XX000' } };
  b.maybeSingle = async () => fail;
  b.single = async () => fail;
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(fail).then(res, rej);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: () => failingBuilder() }) }));

const caller = { athleteId: ME, isStaff: false, isSuperUser: false, role: 'runner' };
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
  mayActFor: (c: typeof caller, id: string) => c.athleteId === id,
}));

// club/champions: its reader rethrows the PostgrestError (lib/champions/server readResults).
vi.mock('@/lib/champions/server', () => ({
  readResults: async () => { throw pgError; },
  readSuggestions: async () => [],
}));

// records/champions: past its gate, the roster read throws.
vi.mock('@/lib/records/gate', () => ({ recordsGate: async () => ({ out: null, caller }) }));
vi.mock('@/lib/records/server', () => ({ readRoster: async () => { throw Object.assign(new Error(LEAK), pgError); } }));

const req = (path: string) => new Request(`http://x${path}`, { headers: { authorization: 'Bearer t' } });

async function expectGeneric500(res: Response, error: string, extra: Record<string, unknown> = {}) {
  expect(res.status).toBe(500);
  const text = await res.text();
  expect(JSON.parse(text)).toEqual({ error, code: 'internal', ...extra });
  for (const leaked of ['secret_col', 'athletes.secret', '42703', 'XX000', 'eq.1111']) expect(text).not.toContain(leaked);
}

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('T111 — no raw Supabase error text in champions / inbox', () => {
  it('GET /api/notifications/inbox: a DB failure → 500 fixed message + code (empty page kept)', async () => {
    const { GET } = await import('@/app/api/notifications/inbox/route');
    await expectGeneric500(await GET(req(`/api/notifications/inbox?athleteId=${ME}`)), 'Failed to load notifications', { items: [], unread: 0 });
  });

  it('GET /api/club/champions: a DB failure → 500 fixed message + code, not a bare throw', async () => {
    const { GET } = await import('@/app/api/club/champions/route');
    await expectGeneric500(await GET(req('/api/club/champions')), 'Failed to load champions');
  });

  it('GET /api/records/champions: a DB failure → 500 fixed message + code', async () => {
    const { GET } = await import('@/app/api/records/champions/route');
    await expectGeneric500(await GET(req('/api/records/champions?month=2026-11')), 'Failed to compute champions');
  });

  it('the real error still reaches the server log', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { GET } = await import('@/app/api/notifications/inbox/route');
    await GET(req(`/api/notifications/inbox?athleteId=${ME}`));
    expect(spy.mock.calls.some((c) => c.some((a) => JSON.stringify(a ?? '').includes('secret_col')))).toBe(true);
  });
});
