import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildCoachDashboard } from '@/lib/academy/coach-dashboard';
import { isQualityWorkout } from '@/lib/plans/session-summary';
import type { AthleteAdherence, WorkoutAdherenceRow } from '@/lib/academy/report';
import type { ParsedWorkout } from '@/lib/ai/types';

const w = (date: string, o: { completed?: boolean; quality?: boolean; optional?: boolean; name?: string } = {}) => ({
  date, name: o.name ?? `s-${date}`, completed: o.completed ?? true, quality: o.quality ?? false,
  planned: { optional: o.optional ?? false },
}) as unknown as WorkoutAdherenceRow;

const athlete = (id: string, name: string, workouts: WorkoutAdherenceRow[]): AthleteAdherence => ({
  athleteId: id, name,
  week: {
    plannedCount: workouts.filter((x) => !x.planned.optional).length,
    completedCount: workouts.filter((x) => !x.planned.optional && x.completed).length,
    completionRate: 0, avgScore: 0, workouts,
  },
}) as AthleteAdherence;

// This plan week starts Sun 2026-11-22; today is Thu 2026-11-26.
const TODAY = '2026-11-26';
const WEEKS = ['2026-11-22', '2026-11-15', '2026-11-08', '2026-11-01', '2026-10-25'];

function weeks(per: Record<string, AthleteAdherence[]>) {
  return WEEKS.map((weekStart) => ({ weekStart, athletes: per[weekStart] ?? [] }));
}

describe('buildCoachDashboard', () => {
  const data = weeks({
    '2026-11-22': [
      athlete('a', 'אבי', [
        w('2026-11-24', { completed: false, quality: true, name: 'Intervals' }), // past → missed
        w('2026-11-26', { completed: false, quality: true }), // today → not yet missed
        w('2026-11-27', { completed: false, quality: true }), // future
        w('2026-11-25', { completed: false, quality: true, optional: true }), // optional → never missed
        w('2026-11-23', { completed: false }), // missed but easy → no flag
      ]),
      athlete('b', 'בתיה', [w('2026-11-24', { quality: true })]),
      athlete('stranger', 'X', [w('2026-11-24', { completed: false, quality: true })]),
    ],
    '2026-11-15': [athlete('a', 'אבי', [w('2026-11-17', { quality: true, completed: false }), w('2026-11-18')])],
    '2026-11-08': [athlete('b', 'בתיה', [w('2026-11-10'), w('2026-11-11', { completed: false })])],
  });
  const d = buildCoachDashboard({ today: TODAY, weeks: data, ids: ['a', 'b'] });

  it('only the caller\'s trainees, even if a report row for someone else slipped in', () => {
    expect(d.trainees.map((t) => t.athleteId).sort()).toEqual(['a', 'b']);
  });
  it('a quality session is missed only once its day is over, never when optional', () => {
    const a = d.trainees.find((t) => t.athleteId === 'a')!;
    expect(a.thisWeek.qualityPlanned).toBe(3);
    expect(a.thisWeek.qualityMissed).toBe(1);
    expect(a.flags).toEqual([
      { kind: 'missed_quality', date: '2026-11-24', weekStart: '2026-11-22', name: 'Intervals' },
      { kind: 'missed_quality', date: '2026-11-17', weekStart: '2026-11-15', name: 's-2026-11-17' },
    ]);
  });
  it('this week + 4 past weeks, most recent first; a week with no plan is null, not 0%', () => {
    const b = d.trainees.find((t) => t.athleteId === 'b')!;
    expect(b.thisWeek).toMatchObject({ weekStart: '2026-11-22', plannedCount: 1, completedCount: 1, completionRate: 1 });
    expect(b.lastWeeks.map((x) => x.weekStart)).toEqual(WEEKS.slice(1));
    expect(b.lastWeeks[0].completionRate).toBeNull();
    expect(b.lastWeeks[1].completionRate).toBe(0.5);
    expect(b.lastWeeksRate).toBe(0.5);
  });
  it('the trainee with missed quality this week comes first', () => {
    expect(d.trainees[0].athleteId).toBe('a');
    expect(d.weekStart).toBe('2026-11-22');
  });
});

describe('isQualityWorkout', () => {
  const pw = (name: string) => ({ name, description: '', dayOfWeek: 2, steps: [] }) as unknown as ParsedWorkout;
  it('intervals / tempo / fartlek are quality; easy and long runs are not', () => {
    expect(isQualityWorkout(pw('אינטרוולים 8x400'))).toBe(true);
    expect(isQualityWorkout(pw('טמפו 6 ק״מ'))).toBe(true);
    expect(isQualityWorkout(pw('Fartlek 10x1'))).toBe(true);
    expect(isQualityWorkout(pw('ריצת שחרור'))).toBe(false);
    expect(isQualityWorkout(pw('ארוכה 24'))).toBe(false);
  });
});

describe('GET /api/academy/coach-dashboard', () => {
  let caller: Record<string, unknown>;
  const visible = vi.fn();
  const all = vi.fn();
  const compute = vi.fn();
  beforeEach(() => {
    vi.resetModules();
    for (const f of [visible, all, compute]) f.mockReset();
    caller = { athleteId: 'coach-1', isStaff: true, isSuperUser: false, role: 'academy_coach' };
    vi.doMock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
    vi.doMock('@/lib/academy/pairing-server', () => ({ visibleTraineeIds: (...a: unknown[]) => visible(...a) }));
    vi.doMock('@/lib/academy/book-server', () => ({ allAcademyTraineeIds: (...a: unknown[]) => all(...a) }));
    vi.doMock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
    vi.doMock('@/lib/academy/report', () => ({ computeAcademyWeekAdherence: (...a: unknown[]) => compute(...a) }));
    visible.mockResolvedValue(new Set(['a']));
    all.mockResolvedValue(['a', 'b']);
    compute.mockImplementation(async (o: { weekStart: string }) => ({
      weekStart: o.weekStart,
      athletes: [athlete('a', 'אבי', [w(o.weekStart)]), athlete('b', 'בתיה', [w(o.weekStart)])],
    }));
  });
  const get = async (q = '') => (await import('@/app/api/academy/coach-dashboard/route')).GET(new Request(`http://x/api/academy/coach-dashboard${q}`));

  it('a runner is refused', async () => {
    caller = { athleteId: 'r', isStaff: false, isSuperUser: false, role: 'runner' };
    expect((await get()).status).toBe(403);
    expect(compute).not.toHaveBeenCalled();
  });
  it('an academy coach gets only their own trainees, five weeks, quality marked', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = await res.json();
    expect(body.trainees.map((t: { athleteId: string }) => t.athleteId)).toEqual(['a']);
    expect(compute).toHaveBeenCalledTimes(5);
    for (const [o] of compute.mock.calls) expect(o).toMatchObject({ onlyAthleteIds: ['a'], withQuality: true });
    expect(compute.mock.calls[0][0]).not.toHaveProperty('withExecution');
    expect(all).not.toHaveBeenCalled();
  });
  it('the manager (visible = null) sees every trainee', async () => {
    visible.mockResolvedValue(null);
    const body = await (await get()).json();
    expect(body.trainees).toHaveLength(2);
  });
  it('a coach with no trainees gets an empty board without any report query', async () => {
    visible.mockResolvedValue(new Set());
    const body = await (await get()).json();
    expect(body.trainees).toEqual([]);
    expect(compute).not.toHaveBeenCalled();
  });
});
