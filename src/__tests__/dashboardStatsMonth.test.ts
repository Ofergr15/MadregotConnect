// /api/dashboard/stats: "plans this month" started the month on the SERVER's clock
// (Vercel = UTC), 2–3 hours after Israel's midnight; on the 1st before 02:00 Israel it
// counted the whole previous month. The delivery rate read rows, capped at 1000.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const gte: string[] = [];
const counts: Record<string, number> = {};
function builder(table: string) {
  const f: { head?: boolean; status?: string } = {};
  const b: Record<string, unknown> = {};
  b.select = (_c: string, o?: { head?: boolean }) => { f.head = !!o?.head; return b; };
  for (const k of ['in', 'order', 'limit']) b[k] = () => b;
  b.eq = (k: string, v: string) => { if (k === 'status') f.status = v; return b; };
  b.gte = (_k: string, v: string) => { gte.push(v); return b; };
  b.then = (res: (v: unknown) => void) => {
    if (table === 'workout_deliveries' && !f.head) {
      // A plain read stops at 1000 rows: here the first thousand are all failures.
      return res({ data: Array.from({ length: 1000 }, () => ({ status: 'failed' })), error: null });
    }
    if (table === 'workout_deliveries') return res({ count: f.status === 'success' ? counts.ok : counts.total, data: null, error: null });
    if (table === 'athletes' && !f.head) return res({ data: [{ id: 'a1', name: 'A', created_at: '2026-01-01', status: 'active' }], error: null });
    return res({ count: 0, data: [], error: null });
  };
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => builder(t) }) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireStaffCaller: async () => ({ denied: null, caller: {} }) }));

// The server's clock: Vercel runs in UTC (the bug does not show on a Mac in Israel time).
const tz = process.env.TZ;
beforeAll(() => { process.env.TZ = 'UTC'; });
afterAll(() => { process.env.TZ = tz; });
afterEach(() => { vi.useRealTimers(); gte.length = 0; });

const get = async () => {
  const { GET } = await import('@/app/api/dashboard/stats/route');
  return GET(new Request('http://x/api/dashboard/stats'));
};

describe('dashboard stats', () => {
  it('Dec 1 00:30 Israel: the month is December, from Israel midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-30T22:30:00Z'));
    await get();
    expect(gte[0]).toBe('2026-11-30T22:00:00.000Z');
  });
  it('summer: Israel midnight is 21:00 UTC', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-15T09:00:00Z'));
    await get();
    expect(gte[0]).toBe('2026-06-30T21:00:00.000Z');
  });
  it('the delivery rate is over every delivery, not the first thousand rows', async () => {
    counts.total = 4000; counts.ok = 3000;
    const r = await get();
    expect(await r.json()).toMatchObject({ deliverySuccessRate: 75, deliveryCount: 4000 });
  });
  // 14.12 report: a club with no deliveries yet read "0% הגיעו לשעון" — as if every workout failed.
  it('nothing sent yet: the rate is null (no data), not 0, and deliveryCount says 0', async () => {
    counts.total = 0; counts.ok = 0;
    const body = await (await get()).json();
    expect(body.deliverySuccessRate).toBeNull();
    expect(body.deliveryCount).toBe(0);
    expect(Object.keys(body)).toEqual(expect.arrayContaining(['athleteCount', 'totalAthletes', 'groupCount', 'planCount', 'deliverySuccessRate', 'recentActivity']));
  });
  it('every delivery failed is still a real 0%, not null', async () => {
    counts.total = 5; counts.ok = 0;
    expect(await (await get()).json()).toMatchObject({ deliverySuccessRate: 0, deliveryCount: 5 });
  });
});
