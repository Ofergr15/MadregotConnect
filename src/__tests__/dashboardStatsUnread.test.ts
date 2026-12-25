// /api/dashboard/stats: a count that was not read is null, never 0, and the others stay. Synthetic data only.
import { beforeEach, expect, it, vi } from 'vitest';

let bad: (q: { table: string; head: boolean; status?: string }) => boolean = () => false;
function builder(table: string) {
  const q: { table: string; head: boolean; status?: string } = { table, head: false };
  const b: Record<string, unknown> = {};
  b.select = (_c: string, o?: { head?: boolean }) => { q.head = !!o?.head; return b; };
  for (const k of ['in', 'order', 'limit', 'gte']) b[k] = () => b;
  b.eq = (k: string, v: string) => { if (k === 'status') q.status = v; return b; };
  b.then = (res: (v: unknown) => void) => res(bad(q)
    ? { count: null, data: null, error: { code: '57014', message: 'PRIVATE timeout' } }
    : { count: q.status === 'success' ? 3 : 4, data: q.head ? null : [{ id: 'a1', name: 'A', created_at: '2026-01-01', status: 'active' }], error: null });
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: builder }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: {} }) }));
const { GET } = await import('@/app/api/dashboard/stats/route');
const get = async () => { const r = await GET(new Request('http://x/api/dashboard/stats')); return { status: r.status, body: await r.json() }; };
const all = { athleteCount: 4, totalAthletes: 4, groupCount: 4, planCount: 4, deliverySuccessRate: 75, deliveryCount: 4 };
beforeEach(() => { bad = () => false; vi.spyOn(console, 'error').mockImplementation(() => {}); });

it('everything read: as before', async () => { expect(await get()).toMatchObject({ status: 200, body: all }); });
it.each<[string, typeof bad, object]>([
  ['the active athletes', (q) => q.table === 'athletes' && q.status === 'active', { athleteCount: null }],
  ['the packs', (q) => q.table === 'groups', { groupCount: null }],
  ['the plans', (q) => q.table === 'weekly_plans' && q.head, { planCount: null }],
  ['the deliveries', (q) => q.table === 'workout_deliveries' && !q.status, { deliverySuccessRate: null, deliveryCount: null }],
  ['the deliveries that arrived', (q) => q.table === 'workout_deliveries' && q.status === 'success', { deliverySuccessRate: null, deliveryCount: null }],
  ['whose deliveries', (q) => q.table === 'athletes' && !q.head, { deliverySuccessRate: null, deliveryCount: null }],
])('%s: only its own number is null', async (_n, b, over) => {
  bad = b;
  const r = await get();
  expect(r).toMatchObject({ status: 200, body: { ...all, ...over } });
  expect(JSON.stringify(r.body)).not.toContain('PRIVATE');
});
