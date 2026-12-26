import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * GET /api/academy/adherence — per-trainee plan compliance for a week.
 * The point is WHO sees which rows: one athlete only for themselves or their coach,
 * the whole table only through the coach's visible set. Synthetic data only.
 */

const requireCallerForAthlete = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({
  requireCallerForAthlete: (r: Request, id: string | null) => requireCallerForAthlete(r, id),
}));
const mayCoach = vi.fn();
const visibleTraineeIds = vi.fn();
vi.mock('@/lib/academy/pairing-server', () => ({
  mayCoach: (...a: unknown[]) => mayCoach(...a),
  visibleTraineeIds: (...a: unknown[]) => visibleTraineeIds(...a),
}));
const compute = vi.fn();
vi.mock('@/lib/academy/report', () => ({ computeAcademyWeekAdherence: (o: unknown) => compute(o) }));

const { GET } = await import('@/app/api/academy/adherence/route');
const get = (q = '') => GET(new Request(`http://x/api/academy/adherence?${q}`));
const report = { weekStart: '2026-12-13', athletes: [{ athleteId: 't1' }, { athleteId: 't2' }, { athleteId: 't3' }] };

beforeEach(() => {
  vi.clearAllMocks();
  requireCallerForAthlete.mockResolvedValue({ denied: null, caller: { athleteId: 'c1' } });
  mayCoach.mockResolvedValue(true);
  visibleTraineeIds.mockResolvedValue(null);
  compute.mockResolvedValue(report);
});

describe('GET /api/academy/adherence', () => {
  it('passes the auth denial through without computing anything', async () => {
    requireCallerForAthlete.mockResolvedValue({ denied: new Response(null, { status: 401 }) });
    expect((await get()).status).toBe(401);
    expect(compute).not.toHaveBeenCalled();
  });

  it('403 when the caller may not coach that athlete', async () => {
    mayCoach.mockResolvedValue(false);
    expect((await get('athleteId=t1')).status).toBe(403);
    expect(compute).not.toHaveBeenCalled();
  });

  it('one athlete: computes only that athlete, with verdicts, and no row filtering', async () => {
    const res = await get('athleteId=t1&weekStart=2026-12-13');
    expect(res.status).toBe(200);
    expect(compute).toHaveBeenCalledWith({ weekStart: '2026-12-13', onlyAthleteId: 't1', withExecution: true, showSecond: true });
    expect(visibleTraineeIds).not.toHaveBeenCalled();
    expect((await res.json()).athletes).toHaveLength(3);
  });

  it('whole table: a coach only gets the trainees visible to them', async () => {
    visibleTraineeIds.mockResolvedValue(new Set(['t2']));
    const body = await (await get()).json();
    expect(body.athletes).toEqual([{ athleteId: 't2' }]);
    expect(compute).toHaveBeenCalledWith(expect.objectContaining({ onlyAthleteId: null }));
  });

  it('whole table: the manager (no restriction) gets every row', async () => {
    visibleTraineeIds.mockResolvedValue(null);
    expect((await (await get()).json()).athletes).toHaveLength(3);
  });

  it('an empty visible set is an empty table, not everyone', async () => {
    visibleTraineeIds.mockResolvedValue(new Set());
    expect((await (await get()).json()).athletes).toEqual([]);
  });

  it('500 with a generic body when the report throws', async () => {
    compute.mockRejectedValue(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await get();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('boom');
  });
});
