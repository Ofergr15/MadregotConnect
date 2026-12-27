import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';

/**
 * D-04: GET /api/academy/week-boards — screen 7's grid in one request. Each board is the
 * single week-board route's own answer under the same headers; the single route is mocked
 * here (it has its own tests), so what is checked is the fan-out: ids, cap, gate, headers,
 * weekStart, and that one failing board never fails the rest.
 */

const denied = vi.fn<() => Response | null>(() => null);
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async () => ({ denied: denied(), caller: { athleteId: 'coach' } }),
}));

const seen: Array<{ athleteId: string | null; weekStart: string | null; auth: string | null }> = [];
let inFlight = 0;
let peak = 0;
vi.mock('@/app/api/academy/week-board/route', () => ({
  GET: async (req: Request) => {
    const u = new URL(req.url);
    const athleteId = u.searchParams.get('athleteId');
    seen.push({ athleteId, weekStart: u.searchParams.get('weekStart'), auth: req.headers.get('authorization') });
    inFlight++; peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 2));
    inFlight--;
    if (athleteId === 'stranger') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    if (athleteId === 'boom') throw new Error('db down');
    return NextResponse.json({ weekStart: '2026-12-20', athleteId, days: [] });
  },
}));

const { GET } = await import('@/app/api/academy/week-boards/route');
const get = (q: string) => GET(new Request(`http://x/api/academy/week-boards?${q}`, { headers: { authorization: 'Bearer t' } }));

beforeEach(() => { seen.length = 0; peak = 0; denied.mockReturnValue(null); });

describe('GET /api/academy/week-boards', () => {
  it('returns each board keyed by athlete, the single route answer unchanged', async () => {
    const res = await get('athleteIds=a,b');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const j = await res.json();
    expect(j.boards).toEqual({
      a: { weekStart: '2026-12-20', athleteId: 'a', days: [] },
      b: { weekStart: '2026-12-20', athleteId: 'b', days: [] },
    });
    expect(j.failed).toEqual({});
  });

  it('forwards the caller headers and weekStart to every board', async () => {
    await get('athleteIds=a,b&weekStart=2026-12-13');
    expect(seen).toHaveLength(2);
    for (const s of seen) {
      expect(s.auth).toBe('Bearer t');
      expect(s.weekStart).toBe('2026-12-13');
    }
  });

  it('a trainee the caller may not coach, or a board that throws, is in failed; the rest still come back', async () => {
    const j = await (await get('athleteIds=a,stranger,boom')).json();
    expect(Object.keys(j.boards)).toEqual(['a']);
    expect(j.failed).toEqual({ stranger: 403, boom: 500 });
  });

  it('dedupes and trims ids', async () => {
    await get('athleteIds=a,%20a%20,,b');
    expect(seen.map((s) => s.athleteId).sort()).toEqual(['a', 'b']);
  });

  it('builds at most 8 boards at once', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `t${i}`).join(',');
    const j = await (await get(`athleteIds=${ids}`)).json();
    expect(Object.keys(j.boards)).toHaveLength(30);
    expect(peak).toBeLessThanOrEqual(8);
  });

  it('400 with no ids or more than 40', async () => {
    expect((await get('athleteIds=')).status).toBe(400);
    const ids = Array.from({ length: 41 }, (_, i) => `t${i}`).join(',');
    expect((await get(`athleteIds=${ids}`)).status).toBe(400);
    expect(seen).toHaveLength(0);
  });

  it('a signed-out caller gets the gate answer and no board is built', async () => {
    denied.mockReturnValue(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }));
    expect((await get('athleteIds=a')).status).toBe(401);
    expect(seen).toHaveLength(0);
  });
});
