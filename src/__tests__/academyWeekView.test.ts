import { describe, it, expect, vi, beforeEach } from 'vitest';
import { pickHeadline, toTraineeWeekView } from '@/lib/academy/week-view';
import { toWeekVsPlanRow } from '@/lib/academy/week-vs-plan';
import type { WorkoutAdherenceRow } from '@/lib/academy/report';

// Fixtures shaped like computeAcademyWeekAdherence({ keepDetail: true }) rows.
type Scope = { label: string; source: 'watch' | 'stream' | 'laps'; truncated: boolean };
function row(o: {
  date?: string; completed?: boolean; scope?: Scope | null; efforts?: { needed: number; attempted: number; found: number } | null;
  graded?: boolean; direction?: string; optional?: boolean; plannedMin?: number; plannedMax?: number; ran?: number;
}): WorkoutAdherenceRow {
  const completed = o.completed ?? true;
  const verdict = o.graded === false || !completed ? null : {
    direction: o.direction ?? 'on_target', paceDeviationSec: 3, paceScope: o.scope ?? null, effortCounts: o.efforts ?? null,
  };
  const ran = o.ran ?? 11000;
  return {
    date: o.date ?? '2026-11-24', name: 'session', completed,
    planned: { optional: o.optional ?? false },
    actual: completed ? { id: `act-${o.date ?? 'x'}`, distance: ran, duration: 3600 } : null,
    distance: { status: 'on_target', plannedMin: o.plannedMin ?? 10000, plannedMax: o.plannedMax ?? 12000, actual: completed ? ran : null, pct: completed ? 100 : null },
    duration: { status: 'on_target', planned: 3600, actual: 3500, pct: 97, estimated: false },
    execution: completed ? { activityId: 'a', status: 'graded', score: 90, direction: o.direction ?? 'on_target', workoutName: 'x' } : null,
    detail: { workout: {}, laps: [{ secret: 'raw laps' }], verdict, efforts: null },
  } as unknown as WorkoutAdherenceRow;
}

describe('pickHeadline — watch first', () => {
  it('a watch-driven workout headlines the watch, even when reps also answered', () => {
    const h = pickHeadline(toWeekVsPlanRow(row({ scope: { label: 'Run 5km', source: 'watch', truncated: false }, efforts: { needed: 6, attempted: 6, found: 6 }, direction: 'slower' })));
    expect(h).toMatchObject({ engine: 'watch', label: 'Run 5km', direction: 'slower' });
  });
  it('no watch → the searched pace block', () => {
    expect(pickHeadline(toWeekVsPlanRow(row({ scope: { label: '20km', source: 'stream', truncated: false } })))).toMatchObject({ engine: 'pace' });
  });
  it('no pace block → reps', () => {
    expect(pickHeadline(toWeekVsPlanRow(row({ efforts: { needed: 8, attempted: 8, found: 7 } })))).toEqual({ engine: 'reps', needed: 8, attempted: 8, found: 7 });
  });
  it('ungraded run → distance only', () => {
    expect(pickHeadline(toWeekVsPlanRow(row({ graded: false })))).toEqual({ engine: 'distance', status: 'on_target', pct: 100 });
  });
  it('not run → no headline, never a confident zero', () => {
    expect(pickHeadline(toWeekVsPlanRow(row({ completed: false })))).toBeNull();
  });
});

describe('toTraineeWeekView — seven plan days', () => {
  const week = {
    plannedCount: 2, completedCount: 1,
    workouts: [
      row({ date: '2026-11-24', scope: { label: 'Run 5km', source: 'watch', truncated: false } }),
      row({ date: '2026-11-26', completed: false }),
      row({ date: '2026-11-26', optional: true, completed: false, plannedMin: 5000, plannedMax: 6000 }),
    ],
    unmatched: [{ id: 'extra', date: '2026-11-28', distance: 7000, duration: 2400 }],
  };
  const v = toTraineeWeekView('t1', '2026-11-22', week, '2026-11-26');

  it('Sunday-anchored, seven consecutive dates, dayOfWeek 0..6', () => {
    expect(v.days.map((d) => d.date)).toEqual(['2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28']);
    expect(v.days.map((d) => d.dayOfWeek)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
  it('sessions land on their own plan date; today flagged from the Israel date passed in', () => {
    expect(v.days[2].sessions).toHaveLength(1);
    expect(v.days[2].sessions[0].headline).toMatchObject({ engine: 'watch' });
    expect(v.days[4].isToday).toBe(true);
    expect(v.days.filter((d) => d.isToday)).toHaveLength(1);
  });
  it('optional sessions are shown but not counted in the planned km', () => {
    expect(v.days[4].sessions).toHaveLength(2);
    expect(v.days[4].plannedM).toEqual({ min: 10000, max: 12000 });
    expect(v.days[4].ranM).toBe(0);
  });
  it('a run no session claimed is shown on its day and counted in ran km, never scored', () => {
    expect(v.days[6].otherRuns).toEqual([{ id: 'extra', distanceM: 7000, durationSec: 2400 }]);
    expect(v.days[6].ranM).toBe(7000);
    expect(v.days[6].sessions).toEqual([]);
  });
  it('never carries raw laps or the full verdict', () => {
    const out = JSON.stringify(v);
    expect(out).not.toContain('raw laps');
    expect(out).not.toContain('detail');
  });
});

describe('GET /api/academy/week-view', () => {
  const access = vi.fn();
  const compute = vi.fn();
  beforeEach(() => {
    vi.resetModules();
    vi.doMock('@/lib/academy/pairing-server', () => ({ requireSelfOrTraineeAccess: (...a: unknown[]) => access(...a) }));
    vi.doMock('@/lib/academy/report', () => ({ computeAcademyWeekAdherence: (...a: unknown[]) => compute(...a) }));
    access.mockResolvedValue({ denied: null, caller: { athleteId: 't1' } });
    compute.mockResolvedValue({ weekStart: '2026-11-22', athletes: [{ athleteId: 't1', week: { plannedCount: 1, completedCount: 1, workouts: [row({})] } }] });
  });
  const get = async (q: string) => (await import('@/app/api/academy/week-view/route')).GET(new Request(`http://x/api/academy/week-view${q}`));

  it('400 without athleteId or with a malformed weekStart', async () => {
    expect((await get('')).status).toBe(400);
    expect((await get('?athleteId=t1&weekStart=junk')).status).toBe(400);
    expect(compute).not.toHaveBeenCalled();
  });
  it('passes the gate\'s refusal through untouched (not your trainee)', async () => {
    access.mockResolvedValue({ denied: new Response('{}', { status: 403 }), caller: {} });
    expect((await get('?athleteId=t1')).status).toBe(403);
    expect(compute).not.toHaveBeenCalled();
  });
  it('200: seven days, one trainee only, private', async () => {
    const res = await get('?athleteId=t1&weekStart=2026-11-22');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await res.json();
    expect(body.days).toHaveLength(7);
    expect(compute).toHaveBeenCalledWith(expect.objectContaining({ onlyAthleteId: 't1', weekStart: '2026-11-22', keepDetail: true }));
  });
  it('a trainee with no plan this week gets seven empty days, not a 404', async () => {
    compute.mockResolvedValue({ weekStart: '2026-11-22', athletes: [] });
    const body = await (await get('?athleteId=t1')).json();
    expect(body.days).toHaveLength(7);
    expect(body.plannedCount).toBe(0);
  });
});

describe('requireSelfOrTraineeAccess', () => {
  let caller: Record<string, unknown>;
  beforeEach(() => {
    vi.resetModules();
    vi.doUnmock('@/lib/academy/pairing-server'); // mocked by the route block above
    vi.doMock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
    vi.doMock('@/lib/academy/trainee-coaches', async (orig) => ({ ...(await orig<object>()), coachIdsOf: async () => ['own-coach'] }));
    vi.doMock('@/lib/supabase/server', () => ({
      createServerClient: () => {
        const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { id: 't1', name: 'T', is_academy: true, academy_coach_id: 'own-coach' }, error: null }) };
        return { from: () => q };
      },
    }));
  });
  const run = async () => (await import('@/lib/academy/pairing-server')).requireSelfOrTraineeAccess(new Request('http://x'), 't1');
  const base = { email: 'x', isSuperUser: false, canApprove: false, role: '', isCoreRunner: false };

  it('the trainee themself', async () => {
    caller = { ...base, athleteId: 't1', isStaff: false, role: 'runner' };
    expect((await run()).denied).toBeNull();
  });
  it('their own academy coach', async () => {
    caller = { ...base, athleteId: 'own-coach', isStaff: true, role: 'academy_coach' };
    expect((await run()).denied).toBeNull();
  });
  it('another academy coach is refused', async () => {
    caller = { ...base, athleteId: 'other-coach', isStaff: true, role: 'academy_coach' };
    expect((await run()).denied?.status).toBe(403);
  });
  it('another runner is refused', async () => {
    caller = { ...base, athleteId: 'r2', isStaff: false, role: 'runner' };
    expect((await run()).denied?.status).toBe(403);
  });
});
