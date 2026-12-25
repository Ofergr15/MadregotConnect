import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

/** The photo routes' own check (lib/auth/verify) does not go through requireSession: a removed member is refused here too. */
const h = vi.hoisted(() => ({ row: {} as Record<string, unknown> }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { email: 'm@x' } }, error: null }) } }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => {
  const q: any = { from: () => q, select: () => q, ilike: async () => ({ data: [{ email: 'm@x', ...h.row }], error: null }) };
  return q;
} }));
const { verifyRequest } = await import('@/lib/auth/verify');
const ask = () => verifyRequest(new NextRequest('https://app.example/api/photos', { headers: { Authorization: 'Bearer t' } }));

describe('verifyRequest', () => {
  beforeEach(() => { h.row = { id: 'm', role: 'runner', approved: true, status: 'active' }; });

  it('a removed runner, coach or admin is nobody', async () => {
    for (const role of ['runner', 'coach', 'admin']) { h.row = { ...h.row, role, status: 'removed' }; expect(await ask()).toBeNull(); }
  });

  it.each(['active', 'invited', 'paused', 'disconnected'])('%s: as before', async (status) => {
    h.row.status = status;
    expect(await ask()).toEqual({ email: 'm@x', athleteId: 'm', role: 'runner' });
  });
});
