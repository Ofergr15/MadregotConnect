import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/features/flags', () => ({ resolveClubScope: vi.fn() }));
vi.mock('@/lib/features/server', () => ({ enablementRows: vi.fn() }));

import { isSignInEligible, linkAppleToAthlete, matchAppleIdentity } from '../apple-signin';

type Row = Record<string, unknown>;
type Result = { data: Row[] | null; error: unknown };

/**
 * A chainable stand-in for the supabase builder. Each `from('athletes')` call pops the
 * next scripted result; the chain is awaitable at any point and records its calls.
 */
function fakeDb(results: Result[]) {
  const calls: Array<{ op: string; args: unknown[] }> = [];
  const db = {
    from: vi.fn(() => {
      const result = results.shift() ?? { data: [], error: null };
      const chain: Record<string, unknown> = {
        then: (res: (v: Result) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result).then(res, rej),
      };
      for (const op of ['select', 'update', 'eq', 'is', 'limit']) {
        chain[op] = (...args: unknown[]) => { calls.push({ op, args }); return chain; };
      }
      return chain;
    }),
  };
  return { db: db as never, calls };
}

const claims = { sub: 'apple-sub-1', email: 'runner@example.test', emailVerified: true, isPrivateEmail: false };
const row = (over: Row = {}): Row => ({
  id: 'a1', email: 'runner@example.test', name: 'Test Runner', group_id: 'g1', status: 'active',
  approved: true, role: 'runner', is_academy: false, apple_sub: null, ...over,
});

describe('isSignInEligible', () => {
  it('requires approval and an open status', () => {
    expect(isSignInEligible({ approved: true, status: 'active' })).toBe(true);
    expect(isSignInEligible({ approved: false, status: 'active' })).toBe(false);
    expect(isSignInEligible({ approved: null, status: 'active' })).toBe(false);
    expect(isSignInEligible({ approved: true, status: 'removed' })).toBe(false);
    expect(isSignInEligible({ approved: true, status: 'disconnected' })).toBe(false);
  });
});

describe('matchAppleIdentity', () => {
  it('matches by sub without touching the row', async () => {
    const { db, calls } = fakeDb([{ data: [row({ apple_sub: 'apple-sub-1' })], error: null }]);
    const m = await matchAppleIdentity(db, claims);
    expect(m).toMatchObject({ kind: 'member', via: 'sub', member: { id: 'a1', email: 'runner@example.test' } });
    expect(calls.some((c) => c.op === 'update')).toBe(false);
  });

  it('is closed for an ineligible row held by the sub', async () => {
    const { db } = fakeDb([{ data: [row({ apple_sub: 'apple-sub-1', approved: false })], error: null }]);
    expect(await matchAppleIdentity(db, claims)).toEqual({ kind: 'closed' });
  });

  it('refuses rather than picks when two rows hold one sub', async () => {
    const { db } = fakeDb([{ data: [row(), row({ id: 'a2' })], error: null }]);
    expect(await matchAppleIdentity(db, claims)).toEqual({ kind: 'not-linked' });
  });

  it('reports not-ready while the apple_sub column is missing, and throws other errors', async () => {
    const missing = fakeDb([{ data: null, error: { code: '42703', message: 'column apple_sub does not exist' } }]);
    expect(await matchAppleIdentity(missing.db, claims)).toEqual({ kind: 'not-ready' });
    const boom = fakeDb([{ data: null, error: { code: 'XX000', message: 'boom' } }]);
    await expect(matchAppleIdentity(boom.db, claims)).rejects.toBeTruthy();
  });

  it.each([
    ['unverified email', { emailVerified: false }],
    ['relay address', { isPrivateEmail: true }],
    ['no email', { email: null }],
  ])('does not fall back to email for %s', async (_n, over) => {
    const { db, calls } = fakeDb([{ data: [], error: null }]);
    expect(await matchAppleIdentity(db, { ...claims, ...over })).toEqual({ kind: 'not-linked' });
    expect(calls.some((c) => c.op === 'eq' && c.args[0] === 'email')).toBe(false);
  });

  it('links by verified email and stores the sub conditionally on still-null', async () => {
    const { db, calls } = fakeDb([
      { data: [], error: null },
      { data: [row()], error: null },
      { data: [{ id: 'a1' }], error: null },
    ]);
    const m = await matchAppleIdentity(db, claims);
    expect(m).toMatchObject({ kind: 'member', via: 'email' });
    expect(calls).toContainEqual({ op: 'update', args: [{ apple_sub: 'apple-sub-1' }] });
    expect(calls).toContainEqual({ op: 'is', args: ['apple_sub', null] });
  });

  it('is not-linked when a racing sign-in wrote the sub first', async () => {
    const { db } = fakeDb([{ data: [], error: null }, { data: [row()], error: null }, { data: [], error: null }]);
    expect(await matchAppleIdentity(db, claims)).toEqual({ kind: 'not-linked' });
  });

  it('never re-points an account tied to a different Apple ID', async () => {
    const { db, calls } = fakeDb([{ data: [], error: null }, { data: [row({ apple_sub: 'someone-else' })], error: null }]);
    expect(await matchAppleIdentity(db, claims)).toEqual({ kind: 'not-linked' });
    expect(calls.some((c) => c.op === 'update')).toBe(false);
  });

  it('is not-linked for zero or several rows with that email', async () => {
    expect(await matchAppleIdentity(fakeDb([{ data: [], error: null }, { data: [], error: null }]).db, claims)).toEqual({ kind: 'not-linked' });
    expect(await matchAppleIdentity(fakeDb([{ data: [], error: null }, { data: [row(), row({ id: 'a2' })], error: null }]).db, claims)).toEqual({ kind: 'not-linked' });
  });

  it('is closed for an ineligible email match and does not store the sub', async () => {
    const { db, calls } = fakeDb([{ data: [], error: null }, { data: [row({ status: 'removed' })], error: null }]);
    expect(await matchAppleIdentity(db, claims)).toEqual({ kind: 'closed' });
    expect(calls.some((c) => c.op === 'update')).toBe(false);
  });
});

describe('linkAppleToAthlete', () => {
  it('links a free Apple ID', async () => {
    const { db } = fakeDb([{ data: [], error: null }, { data: [{ id: 'a1' }], error: null }]);
    expect(await linkAppleToAthlete(db, 'a1', 'sub')).toEqual({ ok: true });
  });

  it('is idempotent for the same row and refuses another holder', async () => {
    expect(await linkAppleToAthlete(fakeDb([{ data: [{ id: 'a1' }], error: null }]).db, 'a1', 'sub')).toEqual({ ok: true });
    expect(await linkAppleToAthlete(fakeDb([{ data: [{ id: 'a2' }], error: null }]).db, 'a1', 'sub')).toEqual({ ok: false, error: 'apple-taken' });
  });

  it('maps a unique-index race to apple-taken', async () => {
    const { db } = fakeDb([{ data: [], error: null }, { data: null, error: { code: '23505' } }]);
    expect(await linkAppleToAthlete(db, 'a1', 'sub')).toEqual({ ok: false, error: 'apple-taken' });
  });

  it('reports not-ready while the column is missing', async () => {
    const { db } = fakeDb([{ data: null, error: { code: 'PGRST204', message: 'apple_sub' } }]);
    expect(await linkAppleToAthlete(db, 'a1', 'sub')).toEqual({ ok: false, error: 'not-ready' });
  });

  it('distinguishes a racing same-sub link, a different sub and a missing row when nothing was written', async () => {
    const same = fakeDb([{ data: [], error: null }, { data: [], error: null }, { data: [{ id: 'a1', apple_sub: 'sub' }], error: null }]);
    expect(await linkAppleToAthlete(same.db, 'a1', 'sub')).toEqual({ ok: true });
    const other = fakeDb([{ data: [], error: null }, { data: [], error: null }, { data: [{ id: 'a1', apple_sub: 'other' }], error: null }]);
    expect(await linkAppleToAthlete(other.db, 'a1', 'sub')).toEqual({ ok: false, error: 'already-linked-self' });
    const gone = fakeDb([{ data: [], error: null }, { data: [], error: null }, { data: [], error: null }]);
    expect(await linkAppleToAthlete(gone.db, 'a1', 'sub')).toEqual({ ok: false, error: 'no-athlete' });
  });
});
