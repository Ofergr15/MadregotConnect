import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assessWorkout, buildPlannedWorkout, DEFAULT_TOLERANCES } from '@/lib/academy/adherence';
import type { ParsedWorkout } from '@/lib/ai/types';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { isStrengthSession } from '@/lib/activities/strength-adherence';

/**
 * FX-1 contract: GET /api/academy/me week rows carry an optional `kind`, and a strength row closed by a
 * logged strength session carries `strengthActivityId` + `strengthDurationSec` (the week's
 * planned-day-or-next rule). Additive only: an old app ignores them; no strength = no fields.
 */

const requireCallerForAthlete = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: (r: Request, id: string) => requireCallerForAthlete(r, id) }));
const strengthOn = vi.fn(async () => true);
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: (f: string) => (f === 'strength_training' ? strengthOn() : Promise.resolve(false)) }));

const computeAcademyWeekAdherence = vi.fn();
vi.mock('@/lib/academy/report', async () => {
  const utils = await import('@/lib/utils');
  return {
    computeAcademyWeekAdherence: (o: unknown) => computeAcademyWeekAdherence(o),
    computeAthleteWeekHistory: async () => [],
    sundayOf: (d?: string | null) => utils.planWeekStartOf(d),
    extractWorkouts: () => [],
  };
});
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ tolerances: DEFAULT_TOLERANCES }) }));
vi.mock('@/lib/academy/thread-server', () => ({ traineeUnreadCount: async () => 0 }));
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => ({}) }));

const tables: Record<string, unknown[]> = {};
const strengthReads: string[] = [];
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const filters: Array<(r: any) => boolean> = [];
      const result = () => ({ data: (tables[table] || []).filter((r) => filters.every((f) => f(r))), error: null });
      const q: any = {
        select: () => q,
        or: () => q,
        eq: (c: string, v: unknown) => {
          if (table === 'athlete_activities' && c === 'activity_type') strengthReads.push(String(v));
          filters.push((r) => r[c] === undefined || r[c] === v); return q;
        },
        in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
        gte: () => q, lte: () => q, lt: () => q, order: () => q, limit: () => q, range: () => q,
        maybeSingle: async () => ({ data: result().data[0] ?? null, error: null }),
        then: (ok: any, bad: any) => Promise.resolve(result()).then(ok, bad),
      };
      return q;
    },
  }),
}));

const { GET } = await import('@/app/api/academy/me/route');
const get = () => GET(new Request('http://x/api/academy/me?athleteId=a1'));

const WEEK = planWeekStartOf();
const TODAY = israelToday();
const MON = addDaysToDateStr(WEEK, 1);
const step = { order: 0, type: 'interval', durationType: 'time', durationValue: 2700, targetType: 'no_target' } as const;
const STRENGTH: ParsedWorkout = { dayOfWeek: 1, name: 'אימון כוח', steps: [step as never] };
const EASY: ParsedWorkout = { dayOfWeek: 0, name: 'ריצה קלה', steps: [{ ...step, durationType: 'distance', durationValue: 8000, type: 'active' } as never] };

function row(w: ParsedWorkout, date: string) {
  return { ...assessWorkout(buildPlannedWorkout(w, date), null), execution: null, workPace: null,
    detail: { workout: w, laps: [], verdict: null, efforts: null } };
}

beforeEach(() => {
  strengthReads.length = 0;
  strengthOn.mockResolvedValue(true);
  requireCallerForAthlete.mockResolvedValue({ denied: null, caller: { athleteId: 'a1' } });
  tables.athletes = [{ id: 'a1', name: 'Demo Trainee', avatar_url: null, is_academy: true, academy_coach_id: null, academy_band_id: null, academy_pace_offset_sec: null, academy_joined_on: null }];
  tables.academy_workout_feedback = [];
  tables.academy_candidates = [];
  tables.academy_tests = [];
  // Monday's strength session logged on Monday (Israel noon), 48:12.
  tables.athlete_activities = [{ id: 'str-1', athlete_id: 'a1', activity_type: 'strength_training', start_time: `${MON}T09:00:00Z`, duration: 2892 }];
  computeAcademyWeekAdherence.mockResolvedValue({
    weekStart: WEEK, weekEnd: addDaysToDateStr(WEEK, 6), tolerances: DEFAULT_TOLERANCES,
    athletes: [{ athleteId: 'a1', name: 'Demo', week: {
      plannedCount: 2, completedCount: 0, completionRate: 0, avgScore: 0,
      workouts: [row(EASY, WEEK), row(STRENGTH, MON)],
    } }],
  });
});

const rows = async () => ((await (await get()).json()).week.workouts) as Array<Record<string, unknown>>;

describe('FX-1: week rows carry kind and the strength session that closed them', () => {
  it('a done strength row carries kind strength, the activity id and its length', async () => {
    const mon = (await rows()).find((r) => r.date === MON)!;
    expect(mon).toMatchObject({ kind: 'strength', strengthActivityId: 'str-1', strengthDurationSec: 2892 });
  });

  it('a run row carries its type and no strength fields', async () => {
    const sun = (await rows()).find((r) => r.date === WEEK)!;
    expect(typeof sun.kind).toBe('string');
    expect(sun.kind).not.toBe('strength');
    expect(sun).not.toHaveProperty('strengthActivityId');
    expect(sun).not.toHaveProperty('strengthDurationSec');
  });

  it('a strength row nobody logged keeps kind and has no id', async () => {
    tables.athlete_activities = [];
    const mon = (await rows()).find((r) => r.date === MON)!;
    expect(mon.kind).toBe('strength');
    expect(mon).not.toHaveProperty('strengthActivityId');
  });

  it('the strength_training flag off for the caller = no id (as GET api/activities/strength/week)', async () => {
    strengthOn.mockResolvedValue(false);
    const mon = (await rows()).find((r) => r.date === MON)!;
    expect(mon).not.toHaveProperty('strengthActivityId');
  });

  it('a week with no strength session never reads strength activities', async () => {
    computeAcademyWeekAdherence.mockResolvedValue({
      weekStart: WEEK, weekEnd: addDaysToDateStr(WEEK, 6), tolerances: DEFAULT_TOLERANCES,
      athletes: [{ athleteId: 'a1', name: 'Demo', week: { plannedCount: 1, completedCount: 0, completionRate: 0, avgScore: 0, workouts: [row(EASY, WEEK)] } }],
    });
    await rows();
    expect(strengthReads).toEqual([]);
  });

  it('a staff caller who is not the trainee\'s coach still gets 403 before any of it', async () => {
    requireCallerForAthlete.mockResolvedValue({ denied: new Response('{}', { status: 403 }), caller: {} });
    expect((await get()).status).toBe(403);
  });
});

describe('isStrengthSession (the app rule, StrengthWeek.isStrength)', () => {
  it('reads the name and the type', () => {
    expect(isStrengthSession('אימון כוח')).toBe(true);
    expect(isStrengthSession('Strength A')).toBe(true);
    expect(isStrengthSession('x', 'strength')).toBe(true);
    expect(isStrengthSession('ריצה קלה', 'easy')).toBe(false);
    expect(isStrengthSession(null)).toBe(false);
  });
});
