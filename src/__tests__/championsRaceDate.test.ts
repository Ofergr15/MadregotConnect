import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Round 8 bug hunt (task 235): /api/admin/champions race dates.
 * "2026-02-30" passed the YYYY-MM-DD shape check and failed in Postgres (a 500,
 * "save failed"); a date after today put a result on the board before the race.
 */
vi.mock('@/lib/auth/require-content-staff', () => ({ requireContentStaff: async () => ({ denied: null, athleteId: 'staff-1' }) }));
const writes: string[] = [];
const chain = (): Record<string, unknown> => {
  const c: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'is', 'single']) c[m] = () => c;
  c.insert = () => { writes.push('insert'); return c; };
  c.update = () => { writes.push('update'); return c; };
  c.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: 'XX000', message: 'stop here' } }).then(ok);
  return c;
};
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: () => chain() }) }));
vi.mock('@/lib/publish/server', () => ({ publishClubPost: async () => ({}) }));
const { POST, PATCH } = await import('@/app/api/admin/champions/route');

const req = (method: string, body: unknown) => new Request('http://x/api/admin/champions', { method, body: JSON.stringify(body) });
const result = { athleteId: 'a1', distance: '10k', seconds: 2400 };

beforeEach(() => {
  writes.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-28T10:00:00Z'));
});

describe('champions race date', () => {
  it('POST: an impossible or future date is a 400 and nothing is inserted', async () => {
    for (const raceDate of ['2026-02-30', '2026-13-01', '2026-12-06', '']) {
      const res = await POST(req('POST', { ...result, raceDate }));
      expect(res.status, raceDate).toBe(400);
    }
    expect(writes).toEqual([]);
  });

  it('POST: today and a past date reach the insert', async () => {
    await POST(req('POST', { ...result, raceDate: '2026-11-28' }));
    await POST(req('POST', { ...result, raceDate: '2025-10-12' }));
    expect(writes).toEqual(['insert', 'insert']);
  });

  it('PATCH: the same rule for an edited date', async () => {
    expect((await PATCH(req('PATCH', { id: 'r1', raceDate: '2026-02-29' }))).status).toBe(400);
    expect((await PATCH(req('PATCH', { id: 'r1', raceDate: '2026-12-01' }))).status).toBe(400);
    expect(writes).toEqual([]);
    await PATCH(req('PATCH', { id: 'r1', raceDate: '2024-02-29' }));
    expect(writes).toEqual(['update']);
  });
});
