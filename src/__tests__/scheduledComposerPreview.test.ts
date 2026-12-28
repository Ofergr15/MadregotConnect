/**
 * Task 253a — the composer's dry-run send: POST /api/admin/scheduled-composer/preview and
 * nextOccurrences(). Counts only, nothing written or sent; members and plain coaches refused
 * through the real gate (requireSession mocked to their session).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextOccurrences } from '@/lib/scheduled-composer/model';

describe('nextOccurrences', () => {
  it('nextOccurrences lists the next n, fewer for a one-off', () => {
    const now = Date.parse('2026-11-28T10:00:00Z');   // Saturday noon, Israel
    expect(nextOccurrences({ sendTime: '07:00', repeatDays: [0, 2], onceDate: null, enabled: true }, now, 3))
      .toEqual(['2026-11-29T05:00:00.000Z', '2026-12-01T05:00:00.000Z', '2026-12-06T05:00:00.000Z']);
    expect(nextOccurrences({ sendTime: '07:00', repeatDays: [], onceDate: '2026-11-30', enabled: true }, now, 3)).toHaveLength(1);
  });
});

// ── The preview route, through the real gate ─────────────────────────────────────
const session = (user: Record<string, unknown>) => {
  vi.doMock('@/lib/auth-session', () => ({
    requireSession: async () => ({ ok: true, user: { email: 'x@x.test', isSuperUser: false, canApprove: false, isStaff: false, athleteId: 'p1', role: 'athlete', roles: ['athlete'], isCoreRunner: false, ...user } }),
    authError: () => new Response('no', { status: 401 }),
  }));
  vi.doMock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
};
const body = { kind: 'message', titleHe: 'x', sendTime: '07:00', repeatDays: [0], audienceType: 'all', push: true };
const writes: string[] = [];
const fakeDb = () => ({
  from: (t: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'or', 'in', 'order', 'range']) q[m] = () => q;
    for (const m of ['insert', 'update', 'upsert', 'delete']) q[m] = () => { writes.push(`${m} ${t}`); return q; };
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve(t === 'athletes' ? { data: [{ id: 'a', status: 'active' }, { id: 'b', status: 'active' }], error: null } : { data: [{ id: 's1', athlete_id: 'a' }], error: null }).then(ok);
    return q;
  },
});
const preview = async () => {
  vi.doMock('@/lib/supabase/server', () => ({ createServerClient: fakeDb }));
  const { POST } = await import('@/app/api/admin/scheduled-composer/preview/route');
  return POST(new Request('http://x/api/admin/scheduled-composer/preview', { method: 'POST', headers: { authorization: 'Bearer x' }, body: JSON.stringify(body) }));
};

describe('POST /api/admin/scheduled-composer/preview', { timeout: 120_000 }, () => {
  afterEach(() => { vi.doUnmock('@/lib/auth-session'); vi.doUnmock('@/lib/maintenance'); vi.doUnmock('@/lib/supabase/server'); writes.length = 0; });

  it('a plain member is refused', async () => {
    vi.resetModules(); session({});
    expect((await preview()).status).toBe(403);
  });
  it('a coach who may not broadcast is refused', async () => {
    vi.resetModules(); session({ isStaff: true, role: 'coach', roles: ['coach'] });
    expect((await preview()).status).toBe(403);
  });
  it('an approver who is not an admin is refused (Q-187)', async () => {
    vi.resetModules(); session({ isStaff: true, role: 'coach', roles: ['coach'], canApprove: true });
    expect((await preview()).status).toBe(403);
  });
  it('an admin gets counts and next runs; nothing is written or sent', async () => {
    vi.resetModules(); session({ isStaff: true, role: 'admin', roles: ['admin'], canApprove: true });
    const res = await preview();
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(out).toMatchObject({ dryRun: true, sent: 0, audience: 2, pushDevices: 1, push: true });
    expect(out.nextRuns).toHaveLength(3);
    expect(JSON.stringify(out)).not.toMatch(/@/);           // counts only, never an address
    expect(writes).toEqual([]);
  });
});

