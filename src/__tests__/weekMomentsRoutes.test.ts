import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/academy/week-moments/mine and /board — the route shells (identity, week anchoring,
 * migration-pending and failure answers). The loaders are mocked; synthetic ids only.
 */

const ME = 'cccccccc-0000-4000-8000-000000000001';

const callerRef: { athleteId: string | null } = { athleteId: ME };
const managerDenied = { current: false };
const traineeWeek = vi.fn();
const managerBoard = vi.fn();

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/auth/self-or-staff', () => ({
  resolveVerifiedCaller: async (r: Request) => {
    if (!r.headers.get('authorization')) return { denied: new Response('{}', { status: 401 }), caller: null };
    return { denied: null, caller: { athleteId: callerRef.athleteId } };
  },
}));
vi.mock('@/lib/academy/pairing-server', () => ({
  requireAcademyManager: async () => (managerDenied.current ? { denied: new Response('{}', { status: 403 }) } : { denied: null }),
}));
vi.mock('@/lib/academy/week-moments-server', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/academy/week-moments-server')>();
  return { ...real, traineeWeek: (...a: unknown[]) => traineeWeek(...a), managerBoard: (...a: unknown[]) => managerBoard(...a) };
});

const mine = await import('@/app/api/academy/week-moments/mine/route');
const board = await import('@/app/api/academy/week-moments/board/route');
const { MomentsNotMigrated } = await import('@/lib/academy/week-moments-server');

const req = (qs = '', auth = true) =>
  new Request(`http://x/api/academy/week-moments/x${qs}`, { headers: auth ? { authorization: 'Bearer t' } : {} });

beforeEach(() => {
  callerRef.athleteId = ME;
  managerDenied.current = false;
  traineeWeek.mockReset();
  managerBoard.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('GET /api/academy/week-moments/mine', () => {
  it('refuses a request without a session', async () => {
    expect((await mine.GET(req('', false))).status).toBe(401);
    expect(traineeWeek).not.toHaveBeenCalled();
  });

  it('answers an empty list for a session with no athlete row, without reading', async () => {
    callerRef.athleteId = null;
    expect(await (await mine.GET(req())).json()).toEqual({ moments: [] });
    expect(traineeWeek).not.toHaveBeenCalled();
  });

  it('reads the caller\'s own moments, for the plan week (Sunday) of the date asked', async () => {
    traineeWeek.mockResolvedValue([{ id: 'm1' }]);
    // 2026-12-16 is a Wednesday → its plan week starts Sunday 2026-12-13.
    const body = await (await mine.GET(req('?weekStart=2026-12-16'))).json();
    expect(body).toEqual({ weekStart: '2026-12-13', moments: [{ id: 'm1' }] });
    expect(traineeWeek).toHaveBeenCalledWith(expect.anything(), ME, '2026-12-13');
  });

  it('ignores an athleteId in the query — identity is the session only', async () => {
    traineeWeek.mockResolvedValue([]);
    await mine.GET(req('?weekStart=2026-12-16&athleteId=someone-else'));
    expect(traineeWeek.mock.calls[0][1]).toBe(ME);
  });

  it('answers the migration code with an empty list while the table is missing', async () => {
    traineeWeek.mockRejectedValue(new MomentsNotMigrated());
    const res = await mine.GET(req('?weekStart=2026-12-16'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ weekStart: null, moments: [], code: 'migration_pending' });
  });

  it('answers 500 on any other failure', async () => {
    traineeWeek.mockRejectedValue(new Error('boom'));
    expect((await mine.GET(req('?weekStart=2026-12-16'))).status).toBe(500);
  });
});

describe('GET /api/academy/week-moments/board', () => {
  it('passes the manager gate\'s refusal through and reads nothing', async () => {
    managerDenied.current = true;
    expect((await board.GET(req('?weekStart=2026-12-16'))).status).toBe(403);
    expect(managerBoard).not.toHaveBeenCalled();
  });

  it('returns the board for the plan week of the date asked', async () => {
    managerBoard.mockResolvedValue({ coaches: [], onTime: 0, total: 0 });
    const res = await board.GET(req('?weekStart=2026-12-16'));
    expect(await res.json()).toEqual({ coaches: [], onTime: 0, total: 0 });
    expect(managerBoard.mock.calls[0][1]).toBe('2026-12-13');
  });

  it('answers 503 with the migration code while the table is missing', async () => {
    managerBoard.mockRejectedValue(new MomentsNotMigrated());
    const res = await board.GET(req('?weekStart=2026-12-16'));
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe('migration_pending');
  });

  it('answers 500 on any other failure', async () => {
    managerBoard.mockRejectedValue(new Error('boom'));
    expect((await board.GET(req('?weekStart=2026-12-16'))).status).toBe(500);
  });
});
