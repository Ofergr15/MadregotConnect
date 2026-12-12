import { describe, expect, it, vi, beforeEach } from 'vitest';

/** T124 GET /api/feed/my-week — gate (verified member, flag off → 404), own pack only, shape. */

const resolve = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (...a: unknown[]) => resolve(...a) }));
const flagOn = vi.fn();
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: (...a: unknown[]) => flagOn(...a) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-12-15' }));
const packOf = vi.fn();
vi.mock('@/lib/feed/my-week', async (orig) => {
  const real = await orig<typeof import('@/lib/feed/my-week')>();
  return {
    ...real,
    callerPack: (_db: unknown, id: string) => packOf(id),
    packWeek: async () => ({
      weekStart: '2026-12-13',
      workouts: [
        { dayOfWeek: 2, name: 'אינטרוולים', workoutName: '8 × 400', description: ' לעבוד על קצב ', steps: [] },
        { dayOfWeek: 0, name: 'קל', steps: [] },
      ],
    }),
    nextEvents: async () => [
      { id: 'e1', kind: 'race', name: 'מרוץ', date: '2026-12-20', endDate: null, startTime: '07:00', location: 'ת"א' },
      { id: 'e2', kind: 'social', name: 'ערב', date: '2026-12-25', endDate: null, startTime: null, location: null },
    ],
  };
});

const { GET } = await import('@/app/api/feed/my-week/route');
const req = (q = '') => new Request(`https://x.test/api/feed/my-week${q}`, { headers: { authorization: 'Bearer t' } });

beforeEach(() => {
  resolve.mockReset(); flagOn.mockReset(); packOf.mockReset();
  resolve.mockResolvedValue({ denied: null, caller: { athleteId: 'me', isStaff: false, isSuperUser: false } });
  flagOn.mockResolvedValue(true);
  packOf.mockResolvedValue({ id: 'g2', name: 'קבוצה 2', groupIndex: 2 });
});

describe('my-week gate', () => {
  it('passes the session refusal through', async () => {
    resolve.mockResolvedValue({ denied: new Response('{}', { status: 401 }), caller: {} });
    expect((await GET(req())).status).toBe(401);
  });
  it('404 while the flag is off', async () => {
    flagOn.mockResolvedValue(false);
    const r = await GET(req());
    expect(r.status).toBe(404);
    expect((await r.json()).code).toBe('feature_off');
  });
  it('404 for a caller with no athlete row', async () => {
    resolve.mockResolvedValue({ denied: null, caller: { athleteId: null, isStaff: true } });
    expect((await GET(req())).status).toBe(404);
  });
  it('reads the pack off the caller, ignoring any id in the request', async () => {
    await GET(req('?athleteId=other&packId=g9'));
    expect(packOf).toHaveBeenCalledWith('me');
  });
});

describe('my-week shape', () => {
  it('returns the week sorted, today picked out, the coach note, two events', async () => {
    const body = await (await GET(req())).json();
    expect(body).toMatchObject({ today: '2026-12-15', weekStart: '2026-12-13', hasPlan: true, pack: { id: 'g2', groupIndex: 2 } });
    expect(body.days.map((d: any) => d.date)).toEqual(['2026-12-13', '2026-12-15']);
    expect(body.todayWorkout).toEqual({ date: '2026-12-15', dayOfWeek: 2, title: '8 × 400', why: 'לעבוד על קצב', isToday: true });
    expect(body.days[0].why).toBeNull();
    expect(body.events).toHaveLength(2);
  });
  it('no pack → empty week, events still there', async () => {
    packOf.mockResolvedValue(null);
    const body = await (await GET(req())).json();
    expect(body).toMatchObject({ pack: null, weekStart: null, hasPlan: false, todayWorkout: null, days: [] });
    expect(body.events).toHaveLength(2);
  });
});
