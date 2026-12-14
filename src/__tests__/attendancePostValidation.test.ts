import { beforeEach, describe, expect, it, vi } from 'vitest';

// Q30-5: POST /api/attendance passed weekStart and day straight to Postgres. "2026-02-30" failed
// the DATE cast and day 9 / 1.5 / "x" broke the upsert, each as a 500 carrying the raw database
// message. Now: 400 with a stable code before any write, and a 500 never echoes the error.

const h = vi.hoisted(() => ({
  upserts: [] as Array<Record<string, unknown>>,
  upsertError: null as null | { message: string; code?: string },
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: () => ({
      upsert: async (row: Record<string, unknown>) => { h.upserts.push(row); return { error: h.upsertError }; },
    }),
  }),
}));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { email: 'a@x', athleteId: 'a1', isStaff: false, isSuperUser: false, role: 'athlete' } }),
}));

const { POST } = await import('@/app/api/attendance/route');
const post = (body: Record<string, unknown>) =>
  POST(new Request('http://x/api/attendance', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
const base = { athleteId: 'a1', weekStart: '2026-11-29', day: 2, attending: true };

beforeEach(() => { h.upserts.length = 0; h.upsertError = null; });

describe('POST /api/attendance validation (Q30-5)', () => {
  it('a valid RSVP is written with an integer day', async () => {
    const res = await post(base);
    expect(res.status).toBe(200);
    expect(h.upserts).toHaveLength(1);
    expect(h.upserts[0]).toMatchObject({ week_start_date: '2026-11-29', day_of_week: 2, attending: true });
  });

  it.each([0, 6, '0', '6'])('day %j is accepted', async (day) => {
    expect((await post({ ...base, day })).status).toBe(200);
    expect(h.upserts[0].day_of_week).toBe(Number(day));
  });

  it.each(['2026-02-30', '2026-13-01', '2026-99-99', '29/11/2026', '2026-11-29T00:00:00Z', 'x'])(
    'weekStart %j → 400 invalid_week_start, nothing written', async (weekStart) => {
      const res = await post({ ...base, weekStart });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'invalid_week_start' });
      expect(h.upserts).toHaveLength(0);
    });

  it.each([7, -1, 1.5, '1.5', 'x', '', ' ', '07x', 99])('day %j → 400 invalid_day, nothing written', async (day) => {
    const res = await post({ ...base, day });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'invalid_day' });
    expect(h.upserts).toHaveLength(0);
  });

  it('a database failure is a 500 that does not echo the error', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.upsertError = { message: 'duplicate key value violates unique constraint "secret_idx"', code: '23505' };
    const res = await post(base);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: 'Internal error', code: 'internal' });
    expect(JSON.stringify(body)).not.toContain('secret_idx');
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});
