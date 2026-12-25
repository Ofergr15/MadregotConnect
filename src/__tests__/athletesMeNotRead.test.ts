import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

/** GET /api/athletes/me: 404 only when there is no such athlete. A read that failed is a 500, and the app keeps its saved profile. */
let error: { code: string; message: string } = { code: '', message: '' };
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => {
    const q: unknown = new Proxy({}, { get: (_t, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error }).then(ok) : () => q) });
    return { from: () => q };
  },
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireCallerForAthlete: async () => ({ denied: null, caller: { athleteId: 'me', isStaff: false, isSuperUser: false } }),
}));
const { GET } = await import('@/app/api/athletes/me/route');

describe('GET /api/athletes/me', () => {
  it.each([
    ['57014', 500], ['08006', 500], ['', 500],
    ['PGRST116', 404], ['22P02', 404],
  ])('%s → %i', async (code, status) => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    error = { code, message: 'x' };
    const res = await GET(new NextRequest('http://x/api/athletes/me?id=me'));
    expect(res.status).toBe(status);
    if (status === 500) expect(await res.json()).toMatchObject({ code: 'internal' });
    quiet.mockRestore();
  });
});
