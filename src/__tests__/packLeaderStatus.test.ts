import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * T123 GET /api/packs/:id/leader-status — gate (leader of that pack / staff, flag off → 404),
 * shape, and that a leader never gets a score, pace, HR or message text.
 */

const gate = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ requirePackLeader: (...a: unknown[]) => gate(...a) }));
const flagOn = vi.fn();
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: (...a: unknown[]) => flagOn(...a),
  enablementRows: async () => [],
}));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<typeof import('@/lib/utils')>()), israelToday: () => '2026-12-15' }));
vi.mock('@/lib/packs/server', () => ({
  loadPack: async (_db: unknown, id: string) => (id === 'pack-1' ? { id, name: 'דבוקה 2', groupIndex: 2 } : null),
  packMembers: async () => [
    { athleteId: 'a1', name: 'אבי', avatarUrl: null, lastSeenAt: null },
    { athleteId: 'a2', name: 'בני', avatarUrl: null, lastSeenAt: null },
  ],
}));
vi.mock('@/lib/academy/ask-coach-unhandled-server', () => ({
  loadUnhandled: async () => ({ rows: [{ athleteId: 'a2', name: 'בני', askedAt: '2026-12-14T08:00:00Z', waitingHours: 30, lastText: 'SECRET', groupId: null }], degraded: false }),
}));
const run = (distance: number) => ({ workoutName: 'ריצה', name: 'ריצה', steps: [{ type: 'run', durationType: 'distance', durationValue: distance }] });
vi.mock('@/lib/packs/leader-status', async (orig) => {
  const real = await orig<typeof import('@/lib/packs/leader-status')>();
  return {
    ...real,
    packWeekWorkouts: async () => ({ weekStart: '2026-12-13', workouts: [{ dayOfWeek: 0, ...run(10000) }, { dayOfWeek: 1, ...run(8000) }, { dayOfWeek: 2, ...run(5000) }, { dayOfWeek: 4, ...run(12000) }] }),
    weekRuns: async () => new Map([['a1', [
      { id: 'r1', date: '2026-12-13', distance: 10050, duration: 3000, averageHr: 150, averagePace: 300 },
      { id: 'r2', date: '2026-12-14', distance: 3000, duration: 900 },
    ]]]),
  };
});

const { GET } = await import('@/app/api/packs/[id]/leader-status/route');
const { dayStatus } = await import('@/lib/packs/leader-status');
const req = () => new Request('https://x.test/api/packs/pack-1/leader-status', { headers: { authorization: 'Bearer t' } });
const p = (id = 'pack-1') => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  gate.mockReset(); flagOn.mockReset();
  gate.mockResolvedValue({ denied: null, caller: { athleteId: 'leader-1' }, asLeader: true });
  flagOn.mockResolvedValue(true);
});

describe('leader-status gate', () => {
  it('passes the gate’s refusal through', async () => {
    gate.mockResolvedValue({ denied: new Response('{}', { status: 403 }), caller: {}, asLeader: false });
    expect((await GET(req(), p())).status).toBe(403);
  });
  it('404 while the flag is off', async () => {
    flagOn.mockResolvedValue(false);
    const r = await GET(req(), p());
    expect(r.status).toBe(404);
    expect((await r.json()).code).toBe('feature_off');
  });
  it('404 for an unknown pack', async () => {
    expect((await GET(req(), p('nope'))).status).toBe(404);
  });
});

describe('leader-status shape', () => {
  it('returns the week day by day and a status per member per day', async () => {
    const r = await GET(req(), p());
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.weekStart).toBe('2026-12-13');
    expect(body.hasPlan).toBe(true);
    expect(body.days).toHaveLength(7);
    expect(body.days[0]).toMatchObject({ date: '2026-12-13', dayOfWeek: 0, hasWorkout: true });
    expect(body.days[0].workout).toBeUndefined();
    const a1 = body.members.find((m: any) => m.athleteId === 'a1');
    expect(a1.days.map((d: any) => d.status)).toEqual(['done', 'partial', 'pending', 'rest', 'upcoming', 'rest', 'rest']);
    expect(a1).toMatchObject({ doneCount: 2, dueCount: 3, waitingForCoach: null });
    const a2 = body.members.find((m: any) => m.athleteId === 'a2');
    expect(a2.days[0].status).toBe('missed');
    expect(a2.waitingForCoach).toEqual({ since: '2026-12-14T08:00:00Z', waitingHours: 30 });
  });
  it('never carries a score, pace, HR or the message text', async () => {
    const text = JSON.stringify(await (await GET(req(), p())).json());
    for (const bad of ['SECRET', 'score', 'pace', 'Hr', 'verdict', 'distance']) expect(text).not.toContain(bad);
  });
});

describe('dayStatus', () => {
  const w = { dayOfWeek: 0, ...run(10000) } as any;
  it('rest without a workout, upcoming after today', () => {
    expect(dayStatus(null, '2026-12-13', '2026-12-15', [])).toBe('rest');
    expect(dayStatus(w, '2026-12-16', '2026-12-15', [])).toBe('upcoming');
  });
  it('pending today with no run, missed before', () => {
    expect(dayStatus(w, '2026-12-15', '2026-12-15', [])).toBe('pending');
    expect(dayStatus(w, '2026-12-14', '2026-12-15', [])).toBe('missed');
  });
});
