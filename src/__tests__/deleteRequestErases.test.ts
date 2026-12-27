// What the app is told before a member deletes their account: does it take everything? Fixture only.
import { beforeEach, describe, expect, it, vi } from 'vitest';

let known: boolean | null | 'throws' = false;
const asked: unknown[][] = [];
vi.mock('@/lib/features/server', () => ({
  featureKnown: async (...a: unknown[]) => { asked.push(a.slice(0, 2)); if (known === 'throws') throw new Error('db'); return known; },
}));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: 'me', email: null } }) }));
vi.mock('@/lib/notifications/staff', () => ({ notifyStaff: async () => {} }));
let error: { code?: string; message: string } | null = null;
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => {
    const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: null, error }) };
    return { from: () => q };
  },
}));
const { GET } = await import('@/app/api/account/delete-request/route');
const get = async () => (await GET(new Request('http://x/api/account/delete-request'))) as Response;
beforeEach(() => { known = false; error = null; asked.length = 0; });

describe('erasesEverything', () => {
  it('is said while the deletion takes everything, for the person who asks', async () => {
    known = true;
    expect(await (await get()).json()).toEqual({ request: null, migrated: true, erasesEverything: true });
    expect(asked).toEqual([['self_delete_everything', 'me']]);
  });
  it.each([[false], [null], ['throws' as const]])('%s: the answer is as it was', async (k) => {
    known = k;
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ request: null, migrated: true });
  });
  it('a request that was not read is still an error', async () => {
    known = true; error = { message: 'timeout' };
    expect((await get()).status).toBe(500);
  });
});
