import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { expectIosContract } from './helpers/ios-contract';

/**
 * PUT /api/athletes/me with only the privacy switches takes an early return. The iOS
 * contract (athletes.me.put) requires athlete.name on every 200, so that reply must
 * carry it too. Synthetic data only.
 */
const ME = '11111111-1111-4111-8111-111111111111';

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from() {
      const chain: Record<string, unknown> = {
        select: () => chain, update: () => chain, eq: () => chain, in: () => chain, is: () => chain,
        maybeSingle: () => Promise.resolve({ data: { name: 'Dana Runner' }, error: null }),
        single: () => Promise.resolve({ data: { name: 'Dana Runner' }, error: null }),
        then: (res: (v: unknown) => unknown) => Promise.resolve({ data: [{ id: ME }], error: null }).then(res),
      };
      return chain;
    },
  }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  requireCallerForAthlete: async () => ({ denied: null, caller: { athleteId: ME, isStaff: false, isSuperUser: false } }),
}));

const { PUT } = await import('@/app/api/athletes/me/route');

describe('athletes.me.put — privacy-only save', () => {
  it.each([
    [{ hrTracePublic: false }],
    [{ defaultHiddenFields: ['pace'] }],
    [{ hrTracePublic: true, defaultHiddenFields: [] }],
  ])('%j still answers with athlete.name', async (patch) => {
    const res = await PUT(new NextRequest('http://x/api/athletes/me', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: ME, ...patch }),
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.athlete.name).toBe('Dana Runner');
    expectIosContract('athletes.me.put', body);
  });
});
