import { beforeEach, describe, expect, it, vi } from 'vitest';

let denied: Response | null = null;
// The route asks who the caller is (ROLE-AUDIT S9: recipients for admins only); an admin here.
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireStaff: async () => denied,
  requireStaffCaller: async () => ({ denied, caller: { role: 'admin', isSuperUser: false } }),
}));
vi.mock('@/lib/email', () => ({ diagnoseEmail: () => ({ configured: true, note: 'synthetic' }) }));

let logResult: { data: unknown; error: unknown } = { data: [], error: null };
let throwOnRead = false;
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => {
      if (throwOnRead) throw new Error('boom');
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'gte', 'order']) chain[m] = () => chain;
      chain.limit = () => Promise.resolve(logResult);
      return chain;
    },
  }),
}));

import { GET } from '@/app/api/admin/email-health/route';

const call = () => GET(new Request('https://example.test/api/admin/email-health'));
const row = (i: number, status: string) => ({
  id: `r${i}`, created_at: `2026-12-1${i % 10}T10:00:00Z`, template: 't', recipients: ['a@example.test'],
  status, error_code: null, error_message: null,
});

beforeEach(() => {
  denied = null;
  throwOnRead = false;
  logResult = { data: [], error: null };
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('GET /api/admin/email-health', () => {
  it('returns the gate response and reads nothing for a non-staff caller', async () => {
    denied = new Response(null, { status: 403 });
    throwOnRead = true;
    expect((await call()).status).toBe(403);
  });

  it('counts by status and lists only the refused/failed/bounced/complained ones', async () => {
    logResult = { data: [row(1, 'sent'), row(2, 'sent'), row(3, 'refused'), row(4, 'bounced')], error: null };
    const body = await (await call()).json();
    expect(body.logged).toBe(true);
    expect(body.counts).toEqual({ sent: 2, refused: 1, bounced: 1 });
    expect(body.failed).toBe(2);
    expect(body.recent.map((r: { id: string }) => r.id)).toEqual(['r3', 'r4']);
  });

  it('caps the worklist at 20', async () => {
    logResult = { data: Array.from({ length: 30 }, (_, i) => row(i, 'failed')), error: null };
    const body = await (await call()).json();
    expect(body.recent).toHaveLength(20);
    expect(body.failed).toBe(30);
  });

  it('still answers the config half when the log table is missing (42P01)', async () => {
    logResult = { data: null, error: { code: '42P01' } };
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.logged).toBe(false);
    expect(body.health).toEqual({ configured: true, note: 'synthetic' });
    expect(body.recent).toEqual([]);
  });

  it('degrades to logged:false on any other read failure instead of 500', async () => {
    logResult = { data: null, error: { code: 'XX000', message: 'secret detail' } };
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.logged).toBe(false);
    expect(body.counts).toEqual({});
    expect(JSON.stringify(body)).not.toContain('secret');
  });
});
