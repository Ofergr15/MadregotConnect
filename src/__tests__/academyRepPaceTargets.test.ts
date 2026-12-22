import { describe, expect, it } from 'vitest';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { paceToMetersPerSecond } from '@/lib/garmin/pace';
import { decidePaceTarget, normalizePref } from '@/lib/academy/pace-alerts';
import { upcomingOnly } from '@/lib/academy/pace-alerts-repush';
import { serializeWatchWorkout } from '@/lib/watch/serialize';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import type { GarminWorkoutStep, StoredPaceProfile } from '@/lib/garmin/types';

/**
 * Coach request 2026-12-22: "set target times INSIDE EACH REPETITION so the watch beeps
 * within ranges", and the owner's correction: the TRAINEE decides whether it beeps.
 *
 *  - every rep inside a repeat group (nested ones too) carries its own pace.zone range
 *    when the plan row has a pace, even if the row's targetType was left 'no_target';
 *  - rest and recovery steps never carry a zone (the pace stays text);
 *  - warm-up / cool-down follow the plan (a pace = an easy ±5% range);
 *  - a rep with no pace is no.target (nothing invented), and it says so as text only;
 *  - one decision function: club athletes never, a "no" never, null = the academy setting.
 */

// What every real groups.pace_profile row holds: no zone table.
const LIVE: StoredPaceProfile = { marathonGoal: 'SUB 3:00', offsetSeconds: 0 };

const step = (o: Partial<WorkoutStep>): WorkoutStep => ({
  order: 1, type: 'interval', durationType: 'distance', durationValue: 400, targetType: 'pace', ...o,
} as WorkoutStep);

// warm-up → 2 × [ 3 × (400 @ 3:30 + 200 jog @ 6:00) + 90 s rest ] → a rep with no pace → cool-down.
const SESSION: ParsedWorkout = {
  name: 'סטים', dayOfWeek: 2,
  steps: [
    step({ order: 1, type: 'warmup', durationValue: 2000, targetPaceMinPerKm: 330, targetPaceMaxPerKm: 360 }),
    step({
      order: 2, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: 2,
      repeatSteps: [
        step({
          order: 1, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: 3,
          repeatSteps: [
            step({ order: 1, type: 'interval', targetPaceMinPerKm: 210 }),
            step({ order: 2, type: 'recovery', durationValue: 200, targetPaceMinPerKm: 360, notes: 'ג׳וג' }),
          ],
        }),
        step({ order: 2, type: 'rest', durationType: 'time', durationValue: 90, targetType: 'no_target', notes: 'עמידה' }),
      ],
    }),
    // The written-week hole: a pace on the row, targetType left at the editor's default.
    step({ order: 3, type: 'interval', durationValue: 1000, targetType: 'no_target', targetPaceMinPerKm: 225, targetPaceMaxPerKm: 230 }),
    // A rep with no pace at all.
    step({ order: 4, type: 'interval', durationValue: 1000, targetType: 'no_target', notes: 'מהיר' }),
    step({ order: 5, type: 'cooldown', durationValue: 1500, targetPaceMinPerKm: 360 }),
  ],
} as unknown as ParsedWorkout;

const steps = (paceTarget: boolean) => convertToGarminWorkout(SESSION, LIVE, { paceTarget }).workoutSegments[0]!.workoutSteps;
const flat = (s: GarminWorkoutStep[]): GarminWorkoutStep[] => s.flatMap(x => [x, ...(x.workoutSteps ? flat(x.workoutSteps) : [])]);
const zone = (s: GarminWorkoutStep) => s.targetType.workoutTargetTypeKey;

describe('academy reps: each rep carries its own pace.zone range', () => {
  const on = steps(true);
  const outer = on[1]!;
  const inner = outer.workoutSteps![0]!;

  it('the rep two repeat levels deep gets ±1.5% around 3:30 (207–213 s/km), fast end first', () => {
    const rep = inner.workoutSteps![0]!;
    expect(zone(rep)).toBe('pace.zone');
    expect(rep.targetValueOne).toBeCloseTo(paceToMetersPerSecond(207));
    expect(rep.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(213));
    expect(rep.targetValueOne!).toBeGreaterThan(rep.targetValueTwo!);
  });

  it('repeat groups themselves never carry a target', () => {
    expect(outer.type).toBe('RepeatGroupDTO');
    expect(inner.type).toBe('RepeatGroupDTO');
    expect(zone(outer)).toBe('no.target');
    expect(zone(inner)).toBe('no.target');
  });

  it('a recovery jog with a pace gets no zone, but still shows its pace and note as text', () => {
    const jog = inner.workoutSteps![1]!;
    expect(zone(jog)).toBe('no.target');
    expect(jog.targetValueOne).toBeUndefined();
    expect(jog.description).toBe('6:00 ג׳וג');
  });

  it('a rest step gets no zone', () => {
    const rest = outer.workoutSteps![1]!;
    expect(zone(rest)).toBe('no.target');
    expect(rest.description).toBe('עמידה');
  });

  it('a rep whose row has a pace but targetType "no_target" is no longer skipped silently', () => {
    const rep = on[2]!;
    expect(zone(rep)).toBe('pace.zone');
    // A real range the coach wrote is sent as written.
    expect(rep.targetValueOne).toBeCloseTo(paceToMetersPerSecond(225));
    expect(rep.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(230));
  });

  it('a rep with no pace in the plan gets no invented range', () => {
    const rep = on[3]!;
    expect(zone(rep)).toBe('no.target');
    expect(rep.targetValueOne).toBeUndefined();
    expect(rep.description).toBe('מהיר');
  });

  it('warm-up and cool-down follow the plan: a written range as written, a single pace ±5%', () => {
    expect(on[0]!.targetValueOne).toBeCloseTo(paceToMetersPerSecond(330));
    expect(on[0]!.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(360));
    expect(on[4]!.targetValueOne).toBeCloseTo(paceToMetersPerSecond(342));
    expect(on[4]!.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(378));
  });

  it('a heart-rate rep keeps its own target type: a stray pace number does not turn it into a pace zone', () => {
    const hr = convertToGarminWorkout({ name: 'hr', dayOfWeek: 1, steps: [step({ targetType: 'heart_rate', targetHrMinPct: 80, targetPaceMinPerKm: 240 })] } as unknown as ParsedWorkout, LIVE, { paceTarget: true })
      .workoutSegments[0]!.workoutSteps[0]!;
    expect(zone(hr)).not.toBe('pace.zone');
  });

  it('off (info-only): not one step carries a target, and the step text is the same as on', () => {
    const off = steps(false);
    for (const s of flat(off)) expect(zone(s)).toBe('no.target');
    expect(flat(off).map(s => s.description)).toEqual(flat(on).map(s => s.description));
  });
});

describe('a club (non-academy) athlete: pace stays info-only', () => {
  it('decidePaceTarget is false whatever is stored or set', () => {
    for (const pref of [true, false, null, undefined]) {
      for (const academyPaceAlerts of [true, false]) {
        expect(decidePaceTarget({ isAcademy: false, pref, academyPaceAlerts })).toBe(false);
        expect(decidePaceTarget({ isAcademy: null, pref, academyPaceAlerts })).toBe(false);
      }
    }
  });

  it('so the converter sends every rep, nested ones included, with no.target', () => {
    const paceTarget = decidePaceTarget({ isAcademy: false, pref: true, academyPaceAlerts: true });
    const out = convertToGarminWorkout(SESSION, LIVE, { paceTarget }).workoutSegments[0]!.workoutSteps;
    for (const s of flat(out)) {
      expect(zone(s)).toBe('no.target');
      expect(s.targetValueOne).toBeUndefined();
      expect(s.targetValueTwo).toBeUndefined();
    }
  });
});

describe('decidePaceTarget: the trainee decides', () => {
  it('null (not answered) keeps today: the academy setting', () => {
    expect(decidePaceTarget({ isAcademy: true, pref: null, academyPaceAlerts: true })).toBe(true);
    expect(decidePaceTarget({ isAcademy: true, pref: null, academyPaceAlerts: false })).toBe(false);
    expect(decidePaceTarget({ isAcademy: true, pref: undefined, academyPaceAlerts: true })).toBe(true);
  });

  it('false = info-only, even with the academy setting on', () => {
    expect(decidePaceTarget({ isAcademy: true, pref: false, academyPaceAlerts: true })).toBe(false);
  });

  it('true = beep, even with the academy-wide default off', () => {
    expect(decidePaceTarget({ isAcademy: true, pref: true, academyPaceAlerts: false })).toBe(true);
  });

  it('a path veto (club week, unpriced paces, the planner veto) beats a "yes"', () => {
    expect(decidePaceTarget({ isAcademy: true, pref: true, academyPaceAlerts: true, veto: true })).toBe(false);
  });

  it('only a real boolean is an answer', () => {
    expect(normalizePref(true)).toBe(true);
    expect(normalizePref(false)).toBe(false);
    for (const v of [null, undefined, 'true', 1, 0, {}]) expect(normalizePref(v)).toBeNull();
  });
});

describe('re-push after a change touches today and later only', () => {
  it('drops past days of the week', () => {
    const w = [0, 1, 2, 3, 6].map(d => ({ dayOfWeek: d, name: String(d), steps: [] }) as unknown as ParsedWorkout);
    // Plan week starts Sunday 2026-12-20; today is Tuesday 2026-12-22.
    expect(upcomingOnly(w, '2026-12-20', '2026-12-22').map(x => x.dayOfWeek)).toEqual([2, 3, 6]);
    expect(upcomingOnly(w, '2026-12-27', '2026-12-22').map(x => x.dayOfWeek)).toEqual([0, 1, 2, 3, 6]);
  });
});

describe('Apple Watch: same rule, no alarm on recovery', () => {
  it('the rep gets a speed-range alert, the paced recovery jog keeps its pace target with no alert', () => {
    const w = {
      name: 'reps', dayOfWeek: 2,
      steps: [step({
        order: 1, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: 4,
        repeatSteps: [
          step({ order: 1, type: 'interval', targetPaceMinPerKm: 210 }),
          step({ order: 2, type: 'recovery', durationValue: 200, targetPaceMinPerKm: 360 }),
        ],
      })],
    } as unknown as ParsedWorkout;
    const out = serializeWatchWorkout(w, { paceProfile: LIVE, alerts: true });
    const all = out.blocks.flatMap(b => b.steps);
    const rep = all.find(x => x.target?.pace?.minSecPerKm === 210);
    const jog = all.find(x => x.target?.pace?.minSecPerKm === 360);
    expect(rep?.alert?.type).toBe('speedRange');
    expect(jog).toBeTruthy();
    expect(jog!.alert).toBeNull();
  });
});
