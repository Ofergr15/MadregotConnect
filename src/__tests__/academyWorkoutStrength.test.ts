import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assessWorkout, buildPlannedWorkout, DEFAULT_TOLERANCES } from '@/lib/academy/adherence';
import type { ParsedWorkout } from '@/lib/ai/types';
import { strengthVerdicts } from '@/lib/activities/strength-adherence';

/**
 * FX-1 contract, the day-sheet half: GET /api/academy/workout (the sheet the month board, the feedback
 * history and the coach's M7 "הריצה" open) answers, beside `sheet`, the day's `kind` and — on a strength
 * day closed by a logged strength session — `strengthActivityId` + `strengthDurationSec`: the week's
 * rule over ALL its strength rows (one session closes one day), gated on the caller's strength_training
 * flag, via lib/academy/strength-rows-server.ts. Who may read it is unchanged (`mayCoach`).
 */

const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));
const mayCoach = vi.fn();
vi.mock('@/lib/academy/pairing-server', () => ({ mayCoach: (c: unknown, id: string) => mayCoach(c, id) }));
const strengthOn = vi.fn(async (_who: string | null | undefined) => true);
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: (f: string, who: string | null | undefined) => (f === 'strength_training' ? strengthOn(who) : Promise.resolve(false)),
}));
const computeAcademyWeekAdherence = vi.fn();
vi.mock('@/lib/academy/report', () => ({
  computeAcademyWeekAdherence: (o: unknown) => computeAcademyWeekAdherence(o),
  sundayOf: () => '2026-10-04',
}));

const tables: Record<string, Array<Record<string, unknown>>> = {};
const strengthReads: string[] = [];
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      const result = () => ({ data: (tables[table] || []).filter((r) => filters.every((f) => f(r))), error: null });
      const q: any = {
        select: () => q, or: () => q, order: () => q, limit: () => q, range: () => q, lte: () => q, gte: () => q, lt: () => q,
        eq: (c: string, v: unknown) => {
          if (table === 'athlete_activities' && c === 'activity_type') strengthReads.push(String(v));
          filters.push((r) => r[c] === undefined || r[c] === v); return q;
        },
        in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
        maybeSingle: async () => ({ data: result().data[0] ?? null, error: null }),
        then: (ok: any, bad: any) => Promise.resolve(result()).then(ok, bad),
      };
      return q;
    },
  }),
}));

const { GET } = await import('@/app/api/academy/workout/route');
const get = (date: string, athleteId = 'a1') => GET(new Request(`http://x/api/academy/workout?athleteId=${athleteId}&date=${date}`));

const RUN: ParsedWorkout = {
  dayOfWeek: 1, name: 'ריצה קלה 10 ק״מ',
  steps: [{ order: 0, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'pace', targetPaceMinPerKm: 340 }],
};
const STRENGTH = (day: number): ParsedWorkout => ({ dayOfWeek: day, name: 'אימון כוח', steps: [] });
const graded = (w: ParsedWorkout, date: string) => ({
  ...assessWorkout(buildPlannedWorkout(w, date), null, DEFAULT_TOLERANCES), execution: null,
  detail: { workout: w, laps: [], verdict: null, efforts: null },
});
function week(rows: ReturnType<typeof graded>[]) {
  return {
    weekStart: '2026-10-04', weekEnd: '2026-10-10', tolerances: DEFAULT_TOLERANCES,
    athletes: [{ athleteId: 'a1', name: 'Noa', week: { plannedCount: rows.length, completedCount: 0, completionRate: 0, avgScore: 0, workouts: rows } }],
  };
}
const act = (id: string, athlete: string, start: string, duration: number) => ({ id, athlete_id: athlete, activity_type: 'strength_training', start_time: start, duration });

beforeEach(() => {
  resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'a1', isStaff: false, isSuperUser: false, role: 'runner' } });
  mayCoach.mockResolvedValue(true);
  strengthOn.mockClear();
  strengthOn.mockImplementation(async () => true);
  strengthReads.length = 0;
  // Mon run, Tue + Thu strength. Tue's is done on Wed (the day after); Thu's is not done.
  computeAcademyWeekAdherence.mockResolvedValue(week([graded(RUN, '2026-10-05'), graded(STRENGTH(2), '2026-10-06'), graded(STRENGTH(4), '2026-10-08')]));
  tables.athlete_activities = [act('str-1', 'a1', '2026-10-07T18:00:00', 2892)];
  tables.academy_workout_feedback = [];
  tables.athletes = [];
});

describe('the day sheet, strength', () => {
  it('a done strength day carries kind + the session id + length, beside an unchanged sheet', async () => {
    const body = await (await get('2026-10-06')).json();
    expect(body).toMatchObject({ kind: 'strength', strengthActivityId: 'str-1', strengthDurationSec: 2892 });
    expect(body.sheet).toMatchObject({ date: '2026-10-06', name: 'אימון כוח' });
    expect(strengthReads).toEqual(['strength_training']);
  });

  it('a not-done strength day = kind only; a run day = its kind, no id', async () => {
    const thu = await (await get('2026-10-08')).json();
    expect(thu.kind).toBe('strength');
    expect(thu).not.toHaveProperty('strengthActivityId');
    const mon = await (await get('2026-10-05')).json();
    expect(mon.kind).not.toBe('strength');
    expect(mon).not.toHaveProperty('strengthActivityId');
  });

  it('judges the day with its week: the same answer as strengthVerdicts over the week (one session, one day)', async () => {
    // Mon + Tue strength, one Tue session: the week's rule gives it to Monday (the day after), so Tuesday is not done.
    computeAcademyWeekAdherence.mockResolvedValue(week([graded(STRENGTH(1), '2026-10-05'), graded(STRENGTH(2), '2026-10-06')]));
    tables.athlete_activities = [act('str-2', 'a1', '2026-10-06T18:00:00', 1500)];
    const v = strengthVerdicts(['2026-10-05', '2026-10-06'], [{ date: '2026-10-06', durationSec: 1500, activityId: 'str-2' }]);
    const mon = await (await get('2026-10-05')).json();
    const tue = await (await get('2026-10-06')).json();
    expect(mon.strengthActivityId ?? null).toBe(v[0].activityId);
    expect(tue.strengthActivityId ?? null).toBe(v[1].activityId);
  });

  it('a coach reads their trainee as before; the flag asked is the caller\'s', async () => {
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: 'coach-1', isStaff: true, isSuperUser: false, role: 'coach' } });
    const body = await (await get('2026-10-06')).json();
    expect(body.strengthActivityId).toBe('str-1');
    expect(strengthOn).toHaveBeenCalledWith('coach-1');
    expect(mayCoach.mock.calls[0][1]).toBe('a1');
  });

  it('refused callers still get 403 and no strength read', async () => {
    mayCoach.mockResolvedValue(false);
    expect((await get('2026-10-06', 'a2')).status).toBe(403);
    expect(strengthReads).toEqual([]);
  });

  it('strength_training off = no id fields; a week with no strength row never reads sessions', async () => {
    strengthOn.mockImplementation(async () => false);
    const off = await (await get('2026-10-06')).json();
    expect(off.kind).toBe('strength');
    expect(off).not.toHaveProperty('strengthActivityId');
    strengthOn.mockClear();
    computeAcademyWeekAdherence.mockResolvedValue(week([graded(RUN, '2026-10-05')]));
    await get('2026-10-05');
    expect(strengthOn).not.toHaveBeenCalled();
  });
});
