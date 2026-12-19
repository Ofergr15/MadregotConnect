import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  findComputedActivityMatch: vi.fn(),
  matchAthleteActivities: vi.fn(),
}));

vi.mock('@/lib/plans/match-athlete-activities', () => ({
  findComputedActivityMatch: m.findComputedActivityMatch,
  matchAthleteActivities: m.matchAthleteActivities,
  isMissingMatchesTable: (e: any) => e?.code === '42P01',
}));

import { ensureMatchedWorkout } from '@/lib/plans/matched-workout';

const workout = { workoutKey: 'w-1', dayOfWeek: 2, name: 'Tempo', steps: [], clipboardText: 'planned text', clipboardImageUrl: 'img.png' } as any;

/** A fake client: matches / plans are served by table; `matchRows` is a queue so a re-match can change the answer. */
function fakeDb(opts: { matches: any[]; plan?: any; matchError?: any }) {
  const queue = [...opts.matches];
  return {
    from(table: string) {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => {
          if (table === 'activity_plan_matches') {
            if (opts.matchError) return { data: null, error: opts.matchError };
            return { data: queue.length > 1 ? queue.shift() : queue[0] ?? null, error: null };
          }
          return { data: opts.plan ?? null, error: null };
        },
      };
      return chain;
    },
  } as any;
}

const row = { weekly_plan_id: 'p1', workout_key: 'w-1', group_number: 2, match_method: 'auto', score: '0.8' };
const plan = { id: 'p1', parsed_workouts: { group2: { workouts: [workout] } } };

beforeEach(() => {
  m.findComputedActivityMatch.mockReset();
  m.matchAthleteActivities.mockReset();
});

describe('ensureMatchedWorkout', () => {
  it('returns the stored match, with the score as a number and the group-specific plan', async () => {
    const r = await ensureMatchedWorkout(fakeDb({ matches: [row], plan }), 'a1', 'ath1');
    expect(r?.workoutKey).toBe('w-1');
    expect(r?.groupNumber).toBe(2);
    expect(r?.score).toBe(0.8);
    expect(r?.plannedText).toBe('planned text');
    expect(r?.clipboardImageUrl).toBe('img.png');
    expect(m.matchAthleteActivities).not.toHaveBeenCalled();
  });

  it('falls back to a flat plan when the group key is absent', async () => {
    const flat = { id: 'p1', parsed_workouts: { workouts: [workout] } };
    const r = await ensureMatchedWorkout(fakeDb({ matches: [row], plan: flat }), 'a1', 'ath1');
    expect(r?.workoutKey).toBe('w-1');
  });

  it('keeps a null score null', async () => {
    const r = await ensureMatchedWorkout(fakeDb({ matches: [{ ...row, score: null }], plan }), 'a1', 'ath1');
    expect(r?.score).toBeNull();
  });

  it('readOnly never persists: computes in memory only', async () => {
    m.findComputedActivityMatch.mockResolvedValue({
      weeklyPlanId: 'p1', workoutKey: 'w-1', groupNumber: 1, matchMethod: 'garmin_workout', score: 1, workout,
    });
    const r = await ensureMatchedWorkout(fakeDb({ matches: [] }), 'a1', 'ath1', { readOnly: true });
    expect(m.matchAthleteActivities).not.toHaveBeenCalled();
    expect(r?.matchMethod).toBe('garmin_workout'); // reported as it was computed, not hardcoded 'auto'
  });

  it('matches, then reads the persisted row', async () => {
    m.matchAthleteActivities.mockResolvedValue(undefined);
    const r = await ensureMatchedWorkout(fakeDb({ matches: [null, row], plan }), 'a1', 'ath1');
    expect(m.matchAthleteActivities).toHaveBeenCalledOnce();
    expect(r?.score).toBe(0.8);
  });

  it('returns null when nothing matches or computes', async () => {
    m.findComputedActivityMatch.mockResolvedValue(null);
    expect(await ensureMatchedWorkout(fakeDb({ matches: [] }), 'a1', 'ath1')).toBeNull();
  });

  it('a lookup error falls through to the computed match', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    m.findComputedActivityMatch.mockResolvedValue({
      weeklyPlanId: 'p1', workoutKey: 'w-1', groupNumber: 1, matchMethod: 'auto', score: 0.5, workout,
    });
    const r = await ensureMatchedWorkout(fakeDb({ matches: [], matchError: { code: 'X' } }), 'a1', 'ath1');
    expect(r?.score).toBe(0.5);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('a missing matches table is silent, and a failing compute answers null instead of throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    m.findComputedActivityMatch.mockRejectedValue(new Error('boom'));
    const r = await ensureMatchedWorkout(fakeDb({ matches: [], matchError: { code: '42P01' } }), 'a1', 'ath1');
    expect(r).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1); // only the compute failure
    warn.mockRestore();
  });
});
