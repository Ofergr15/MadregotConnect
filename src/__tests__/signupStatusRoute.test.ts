import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * POST /api/public/signup/status — the two promises the public route rests on:
 *   1. a wrong id and a wrong secret are the SAME 404, whatever state the request is in,
 *      and neither one changes anything;
 *   2. the one-time session grant is minted once, also when two polls overlap.
 * The plain happy paths live in onboardingNative.test.ts. Synthetic data only.
 */
type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let updates: Array<{ table: string; patch: Row }>;
/** When > 0, reads of signup_requests wait until this many have arrived (overlapping polls). */
let holdReads = 0;
let held: Array<() => void> = [];

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  const run = () => {
    const hit = (tables[table] || []).filter((r) => filters.every((f) => f(r)));
    if (patch) {
      updates.push({ table, patch });
      for (const r of hit) Object.assign(r, patch);
    }
    // Copies, as the real client returns: a later write must not reach an earlier read.
    return { data: hit.map((r) => ({ ...r })), error: null };
  };
  const chain: Record<string, unknown> = {
    select: () => chain,
    update: (p: Row) => { patch = p; return chain; },
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return chain; },
    in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return chain; },
    limit: () => chain,
    is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return chain; },
    maybeSingle: async () => {
      const data = run().data[0] ?? null;
      if (table === 'signup_requests' && holdReads > 0) {
        await new Promise<void>((release) => {
          held.push(release);
          if (held.length === holdReads) { holdReads = 0; held.forEach((r) => r()); }
        });
      }
      return { data, error: null };
    },
    then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
  };
  return chain;
}

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: query }) }));
vi.mock('@/lib/notifications/routing', () => ({ recipientsForKind: async () => [] }));
vi.mock('@/lib/features/server', () => ({ readEnablementRows: async () => ({ rows: [], failed: false }) }));
const mint = vi.fn();
vi.mock('@/lib/auth/member-session', () => ({ mintMemberSession: (...a: unknown[]) => mint(...a) }));

const { POST } = await import('@/app/api/public/signup/status/route');
const { __resetRateLimit, hashStatusSecret, newStatusSecret } = await import('@/lib/onboarding/signup-status');

const ID = '11111111-2222-3333-4444-555555555555';
const OTHER_ID = '99999999-2222-3333-4444-555555555555';
const SECRET = newStatusSecret();
const MINTED = { ok: true, body: { ok: true, athleteId: 'a1', session: { access_token: 't' } } };

const ask = (body: unknown) => POST(new Request('https://x.test/api/public/signup/status', {
  method: 'POST', body: JSON.stringify(body), headers: { 'x-forwarded-for': '10.0.0.1' },
}));
const request = () => tables.signup_requests[0];
/** Everything a caller can see of an answer. */
const seen = async (res: Response) => ({ status: res.status, headers: [...res.headers], body: await res.text() });

beforeEach(() => {
  // Minutes after the approval: the grant ends GRANT_DAYS later (joinLinkFollowUp.test.ts).
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-21T08:05:00Z') });
  __resetRateLimit();
  updates = [];
  holdReads = 0;
  held = [];
  mint.mockReset().mockResolvedValue(MINTED);
  tables = {
    signup_requests: [{
      id: ID, status: 'approved', created_at: '2026-11-21T07:41:00Z', status_secret_hash: hashStatusSecret(SECRET),
      status_grant_used_at: null, notify_opt_in_at: null, athlete_id: 'a1', group_id: null, approved_by: null, approved_at: '2026-11-21T08:00:00Z',
    }],
    athletes: [{ id: 'a1', email: 'runner@example.test', name: 'Noa Barak', group_id: null, status: 'invited', approved: true, created_at: '2026-11-21T08:00:01Z' }],
    groups: [],
  };
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('wrong id and wrong secret are the same 404', () => {
  it.each(['pending', 'approved', 'rejected'])('on a request that is %s', async (status) => {
    request().status = status;
    const wrongSecret = await seen(await ask({ id: ID, secret: newStatusSecret() }));
    const wrongId = await seen(await ask({ id: OTHER_ID, secret: SECRET }));
    expect(wrongSecret.status).toBe(404);
    expect(JSON.parse(wrongSecret.body)).toEqual({ error: 'not-found' });
    expect(wrongId).toEqual(wrongSecret);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['not a string', 12345],
    ['cut short', SECRET.slice(0, -1)],
    ['the stored hash itself', hashStatusSecret(SECRET)],
  ])('a secret that is %s answers like an unknown id', async (_name, secret) => {
    const wrongId = await seen(await ask({ id: OTHER_ID, secret: SECRET }));
    expect(wrongId.status).toBe(404);
    expect(await seen(await ask({ id: ID, secret }))).toEqual(wrongId);
  });

  it('a request that never got a secret answers the same 404', async () => {
    request().status_secret_hash = null;
    const wrongId = await seen(await ask({ id: OTHER_ID, secret: SECRET }));
    expect(wrongId.status).toBe(404);
    expect(await seen(await ask({ id: ID, secret: SECRET }))).toEqual(wrongId);
  });

  it('neither writes, mints, nor uses up the grant of the real applicant', async () => {
    await ask({ id: ID, secret: newStatusSecret(), notify: true });
    await ask({ id: OTHER_ID, secret: SECRET, notify: true });
    expect(updates).toEqual([]);
    expect(mint).not.toHaveBeenCalled();
    const real = await (await ask({ id: ID, secret: SECRET })).json();
    expect(real.session).toEqual(MINTED.body);
  });
});

describe('the session grant is minted once', () => {
  it('two overlapping polls that both read it as unused: one session between them', async () => {
    holdReads = 2;
    const answers = await Promise.all([ask({ id: ID, secret: SECRET }), ask({ id: ID, secret: SECRET })]);
    const bodies = await Promise.all(answers.map((r) => r.json()));
    expect(held).toHaveLength(2);
    expect(bodies.map((b) => b.status)).toEqual(['approved', 'approved']);
    expect(bodies.filter((b) => b.session)).toHaveLength(1);
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('is claimed before the session is minted', async () => {
    let usedAtMint: unknown = null;
    mint.mockImplementation(async () => { usedAtMint = request().status_grant_used_at; return MINTED; });
    await ask({ id: ID, secret: SECRET });
    expect(usedAtMint).toEqual(expect.any(String));
  });

  it('a grant used earlier is never minted again', async () => {
    request().status_grant_used_at = '2026-11-21T08:00:00Z';
    const body = await (await ask({ id: ID, secret: SECRET })).json();
    expect(body.status).toBe('approved');
    expect(body).not.toHaveProperty('session');
    expect(mint).not.toHaveBeenCalled();
    expect(request().status_grant_used_at).toBe('2026-11-21T08:00:00Z');
  });

  it('a failed mint gives the grant back: the next poll gets the session, the one after does not', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mint.mockResolvedValueOnce({ ok: false, error: 'auth down' });
    const failed = await ask({ id: ID, secret: SECRET });
    expect(failed.status).toBe(200);
    expect(await failed.json()).not.toHaveProperty('session');
    expect(request().status_grant_used_at).toBeNull();
    expect(tables.athletes[0].last_seen_at).toBeUndefined(); // a failed mint is not a sign-in
    expect((await (await ask({ id: ID, secret: SECRET })).json()).session).toEqual(MINTED.body);
    expect(await (await ask({ id: ID, secret: SECRET })).json()).not.toHaveProperty('session');
    expect(mint).toHaveBeenCalledTimes(2);
  });

  it('a poll before the approval does not use the grant', async () => {
    request().status = 'pending';
    expect(await (await ask({ id: ID, secret: SECRET })).json()).not.toHaveProperty('session');
    expect(request().status_grant_used_at).toBeNull();
    request().status = 'approved';
    expect((await (await ask({ id: ID, secret: SECRET })).json()).session).toEqual(MINTED.body);
  });
});

describe('the session grant is only for the account this approval created', () => {
  const athlete = () => tables.athletes[0];

  it('an account the approval created gets it', async () => {
    const body = JSON.parse((await seen(await ask({ id: ID, secret: SECRET }))).body);
    expect(body.session).toBeDefined();
    expect(mint).toHaveBeenCalledTimes(1);
  });

  it('an account that existed before the approval does not, and the grant is left unused', async () => {
    athlete().created_at = '2026-10-01T10:00:00Z';
    const body = JSON.parse((await seen(await ask({ id: ID, secret: SECRET }))).body);
    expect(body.status).toBe('approved');
    expect(body.session).toBeUndefined();
    expect(mint).not.toHaveBeenCalled();
  });

  it.each([
    ['a staff role', { role: 'coach' }],
    ['a staff extra role', { role: 'runner', extra_roles: ['academy_manager'] }],
  ])('an account with %s does not', async (_n, patch) => {
    Object.assign(athlete(), patch);
    const body = JSON.parse((await seen(await ask({ id: ID, secret: SECRET }))).body);
    expect(body.session).toBeUndefined();
    expect(mint).not.toHaveBeenCalled();
  });

  it('no approval time or no creation time: no session (sign in by code)', async () => {
    request().approved_at = null;
    expect(JSON.parse((await seen(await ask({ id: ID, secret: SECRET }))).body).session).toBeUndefined();
    request().approved_at = '2026-11-21T08:00:00Z';
    delete athlete().created_at;
    expect(JSON.parse((await seen(await ask({ id: ID, secret: SECRET }))).body).session).toBeUndefined();
    expect(mint).not.toHaveBeenCalled();
  });
});
