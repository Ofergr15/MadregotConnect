import { describe, expect, it } from 'vitest';
import { assessWorkout, buildPlannedWorkout } from '@/lib/academy/adherence';
import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * A plan day written as a time range ("40-50 דק׳") is stored as durationValue 2400 +
 * durationMaxValue 3000 (lib/plans/auto-fix, day-session/workout). The duration row used
 * to be graded against 2400 alone (±15% → 34-46 min), so running the long end of what the
 * coach asked for read as 'over' and cost a third of the score. Synthetic plans only.
 */
const ranged = (min: number, max: number): ParsedWorkout => ({
  dayOfWeek: 0, name: 'Easy',
  steps: [{ type: 'active', durationType: 'time', durationValue: min, durationMaxValue: max }],
} as unknown as ParsedWorkout);
const run = (sec: number) => ({ id: 'r', date: '2026-12-20', distance: 9000, duration: sec, movingDuration: sec });

describe('a time range in the plan is graded against the whole range', () => {
  const planned = buildPlannedWorkout(ranged(2400, 3000), '2026-12-20');

  it('keeps both ends on the planned workout', () => {
    expect(planned.durationSec).toBe(2400);
    expect(planned.durationMaxSec).toBe(3000);
  });

  it.each([[2400, 'on_target'], [2700, 'on_target'], [3000, 'on_target'], [3500, 'over'], [2000, 'under']] as const)(
    '%i s → %s', (sec, status) => {
      expect(assessWorkout(planned, run(sec)).duration.status).toBe(status);
    });

  it('reports the long end beside the short one', () => {
    const d = assessWorkout(planned, run(3000)).duration;
    expect(d.planned).toBe(2400);
    expect(d.plannedMax).toBe(3000);
  });

  it('a single time is unchanged: no durationMaxSec, graded on that time', () => {
    const single = buildPlannedWorkout(ranged(2400, 0), '2026-12-20');
    expect(single.durationMaxSec).toBeUndefined();
    expect(assessWorkout(single, run(3000)).duration.status).toBe('over');
    expect(assessWorkout(single, run(2400)).duration.status).toBe('on_target');
  });

  it('a repeated ranged step counts its long end each time', () => {
    const w = { dayOfWeek: 0, name: 'Reps', steps: [{ type: 'repeat', repeatCount: 3, repeatSteps: [
      { type: 'active', durationType: 'time', durationValue: 300, durationMaxValue: 360 },
    ] }] } as unknown as ParsedWorkout;
    const p = buildPlannedWorkout(w, '2026-12-20');
    expect(p.durationSec).toBe(900);
    expect(p.durationMaxSec).toBe(1080);
  });
});
