import { describe, it, expect } from 'vitest';
import { convertToGarminWorkout, ConvertOptions } from '../lib/garmin/converter';
import { getDefaultPaceProfile, getPaceForZone, paceToMetersPerSecond } from '../lib/garmin/pace';
import { ParsedWorkout, WorkoutStep } from '../lib/ai/types';
import { StoredPaceProfile } from '../lib/garmin/types';

const paceProfile = getDefaultPaceProfile();

// The shape every `groups.pace_profile` row in production actually has: a goal
// and a sec/km offset, no zone paces. The zone table above is a test fixture and
// nothing else, which is exactly why the zone path could throw in production for
// years while these tests stayed green.
const LIVE_PROFILE: StoredPaceProfile = { marathonGoal: 'SUB 2:30', offsetSeconds: 0 };

// Wrap a single step in a ParsedWorkout and return the first converted Garmin step.
function convertSingle(step: Partial<WorkoutStep>, opts?: ConvertOptions, profile: StoredPaceProfile = paceProfile) {
  const full: WorkoutStep = {
    order: 1,
    type: 'interval',
    durationType: 'time',
    durationValue: 45,
    targetType: 'pace',
    ...step,
  } as WorkoutStep;
  const workout = {
    name: 'test',
    dayOfWeek: 0,
    steps: [full],
  } as unknown as ParsedWorkout;
  return convertToGarminWorkout(workout, profile, opts).workoutSegments[0].workoutSteps[0];
}

describe('convertToGarminWorkout — pace as info, not an alerting target', () => {
  it('never emits a pace-zone target (no alert) for a pace step', () => {
    const s = convertSingle({ targetType: 'pace', targetPaceMinPerKm: 200 });
    expect(s.targetType.workoutTargetTypeId).toBe(1);
    expect(s.targetType.workoutTargetTypeKey).toBe('no.target');
    expect(s.targetValueOne).toBeUndefined();
    expect(s.targetValueTwo).toBeUndefined();
  });

  it('keeps the coach bracket notation verbatim when notes carry the pace', () => {
    const s = convertSingle({
      targetType: 'pace',
      targetPaceMinPerKm: 200,
      notes: '3:20 (3:30) ((3:40))',
    });
    expect(s.description).toBe('3:20 (3:30) ((3:40))');
  });

  it('synthesizes a pace range from numeric fields when notes are empty', () => {
    const s = convertSingle({
      targetType: 'pace',
      targetPaceMinPerKm: 195, // 3:15
      targetPaceMaxPerKm: 200, // 3:20
      notes: undefined,
    });
    expect(s.description).toBe('3:15-3:20');
  });

  it('synthesizes a single pace from a single numeric field', () => {
    const s = convertSingle({
      targetType: 'pace',
      targetPaceMinPerKm: 200, // 3:20
      notes: undefined,
    });
    expect(s.description).toBe('3:20');
  });

  it('synthesizes a pace range from the zone when only targetZone is set', () => {
    const s = convertSingle({
      targetType: 'pace',
      targetPaceMinPerKm: undefined,
      targetZone: 'easy', // default profile easy = 330-390 => 5:30-6:30
      notes: undefined,
    });
    expect(s.description).toBe('5:30-6:30');
  });

  it('prepends the synthesized pace to non-pace notes (e.g. gel cue)', () => {
    const s = convertSingle({
      targetType: 'pace',
      targetPaceMinPerKm: 200,
      notes: 'ג׳ל',
    });
    expect(s.description).toBe('3:20 ג׳ל');
  });

  it('leaves no_target steps with no pace target and just their notes', () => {
    const s = convertSingle({
      type: 'rest',
      durationType: 'time',
      durationValue: 120,
      targetType: 'no_target',
      targetPaceMinPerKm: undefined,
      notes: 'הליכה',
    });
    expect(s.targetType.workoutTargetTypeKey).toBe('no.target');
    expect(s.targetValueOne).toBeUndefined();
    expect(s.description).toBe('הליכה');
  });
});

describe('convertToGarminWorkout — academy pace-zone target (paceTarget:true)', () => {
  it('a single pace on a work step is sent as the ±1.5% watch range screen 4 prints', () => {
    const s = convertSingle(
      { targetType: 'pace', targetPaceMinPerKm: 200, notes: '3:20' },
      { paceTarget: true }
    );
    expect(s.targetType.workoutTargetTypeId).toBe(6);
    expect(s.targetType.workoutTargetTypeKey).toBe('pace.zone');
    // 3:20 ± 1.5% → 3:17–3:23 (lib/academy/watch-range.ts).
    expect(s.targetValueOne).toBeCloseTo(paceToMetersPerSecond(197));
    expect(s.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(203));
    // Pace still shown as text alongside the enforced target
    expect(s.description).toBe('3:20');
  });

  it('a single pace on an easy step gets ±5%', () => {
    const s = convertSingle(
      { type: 'warmup', targetType: 'pace', targetPaceMinPerKm: 340 },
      { paceTarget: true }
    );
    expect(s.targetValueOne).toBeCloseTo(paceToMetersPerSecond(323));
    expect(s.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(357));
  });

  it('without alerts nothing changes: info-only, no zone', () => {
    const s = convertSingle({ targetType: 'pace', targetPaceMinPerKm: 200, notes: '3:20' });
    expect(s.targetType.workoutTargetTypeKey).toBe('no.target');
    expect(s.targetValueOne).toBeUndefined();
  });

  it('emits both bounds for a genuine pace range', () => {
    const s = convertSingle(
      { targetType: 'pace', targetPaceMinPerKm: 195, targetPaceMaxPerKm: 200 },
      { paceTarget: true }
    );
    expect(s.targetType.workoutTargetTypeKey).toBe('pace.zone');
    expect(s.targetValueOne).toBeCloseTo(paceToMetersPerSecond(195));
    expect(s.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(200));
  });

  it('derives the pace-zone bounds from the zone when no numeric pace is set', () => {
    const s = convertSingle(
      { targetType: 'pace', targetPaceMinPerKm: undefined, targetZone: 'easy' },
      { paceTarget: true }
    );
    // default profile easy = 330-390
    expect(s.targetType.workoutTargetTypeKey).toBe('pace.zone');
    expect(s.targetValueOne).toBeCloseTo(paceToMetersPerSecond(330));
    expect(s.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(390));
  });

  it('does not add a target to non-pace steps even with paceTarget:true', () => {
    const s = convertSingle(
      { type: 'rest', targetType: 'no_target', targetPaceMinPerKm: undefined, notes: 'הליכה' },
      { paceTarget: true }
    );
    expect(s.targetType.workoutTargetTypeKey).toBe('no.target');
    expect(s.targetValueOne).toBeUndefined();
  });

  it('applies the pace-zone target to steps inside a repeat group', () => {
    const s = convertSingle(
      {
        type: 'interval',
        targetType: 'no_target',
        targetPaceMinPerKm: undefined,
        durationType: 'open',
        repeatCount: 4,
        repeatSteps: [
          { order: 1, type: 'interval', durationType: 'distance', durationValue: 400, targetType: 'pace', targetPaceMinPerKm: 200, notes: '3:20' } as WorkoutStep,
          { order: 2, type: 'recovery', durationType: 'time', durationValue: 60, targetType: 'no_target', notes: 'הליכה' } as WorkoutStep,
        ],
      },
      { paceTarget: true }
    );
    expect(s.type).toBe('RepeatGroupDTO');
    const child = s.workoutSteps![0];
    expect(child.targetType.workoutTargetTypeKey).toBe('pace.zone');
    expect(child.targetValueOne).toBeCloseTo(paceToMetersPerSecond(197));
    expect(child.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(203));
  });
});

// ── The production pace_profile shape ────────────────────────────────────────
//
// Every group in the live database stores `{ marathonGoal, offsetSeconds }` —
// there is no zone table anywhere — and push-workouts hands that object straight
// to the converter. A zone-only pace step therefore used to throw a TypeError
// (`Cannot read properties of undefined (reading 'min')`) inside
// convertToGarminWorkout, which the per-athlete try/catch in push-workouts turned
// into a failed delivery for that athlete's entire week. One such step exists in
// real plan data (the 2026-05-31 Saturday easy run), so this was reachable, not
// theoretical.
describe('convertToGarminWorkout — a pace_profile with no zone paces (production shape)', () => {
  it('getPaceForZone returns null instead of undefined', () => {
    expect(getPaceForZone('easy', LIVE_PROFILE)).toBeNull();
    expect(getPaceForZone('interval', LIVE_PROFILE)).toBeNull();
    expect(getPaceForZone('easy', {})).toBeNull();
    expect(getPaceForZone('easy', null)).toBeNull();
  });

  it('still resolves a real zone table, and still falls back to easy for an unknown zone', () => {
    expect(getPaceForZone('interval', paceProfile)).toEqual({ min: 240, max: 260 });
    expect(getPaceForZone('nonsense', paceProfile)).toEqual(paceProfile.easy);
  });

  it('converts a zone-only pace step without throwing', () => {
    expect(() => convertSingle(
      { targetType: 'pace', targetPaceMinPerKm: undefined, targetZone: 'easy', notes: undefined },
      undefined,
      LIVE_PROFILE,
    )).not.toThrow();
  });

  it('omits the pace label rather than inventing one', () => {
    const s = convertSingle(
      { targetType: 'pace', targetPaceMinPerKm: undefined, targetZone: 'easy', notes: undefined },
      undefined,
      LIVE_PROFILE,
    );
    expect(s.description).toBeUndefined();
  });

  it('keeps the coach notes when there is no pace to add to them', () => {
    const s = convertSingle(
      { targetType: 'pace', targetPaceMinPerKm: undefined, targetZone: 'easy', notes: 'ריצה קלה' },
      undefined,
      LIVE_PROFILE,
    );
    expect(s.description).toBe('ריצה קלה');
  });

  it('leaves the step on no.target under paceTarget:true instead of alerting on an invented range', () => {
    const s = convertSingle(
      { targetType: 'pace', targetPaceMinPerKm: undefined, targetZone: 'easy' },
      { paceTarget: true },
      LIVE_PROFILE,
    );
    expect(s.targetType.workoutTargetTypeKey).toBe('no.target');
    expect(s.targetValueOne).toBeUndefined();
    expect(s.targetValueTwo).toBeUndefined();
  });

  it('a numeric pace is unaffected — it never needed the profile', () => {
    const s = convertSingle(
      { targetType: 'pace', targetPaceMinPerKm: 200, notes: '3:20' },
      { paceTarget: true },
      LIVE_PROFILE,
    );
    expect(s.targetType.workoutTargetTypeKey).toBe('pace.zone');
    expect(s.targetValueOne).toBeCloseTo(paceToMetersPerSecond(197));
    expect(s.description).toBe('3:20');
  });
});

// ── paceTarget on vs off across a whole workout (issue #306) ────────────────
//
// The academy flag must only ever touch the three target fields of a pace step.
// Everything the watch uses to run the session — step types, end conditions,
// distances, times, numbering, repeat structure, on-screen text — is the same
// with it on or off.

const TARGET_FIELDS = ['targetType', 'targetValueOne', 'targetValueTwo'] as const;

function stripTargets(steps: ReturnType<typeof convertToGarminWorkout>['workoutSegments'][0]['workoutSteps']): unknown[] {
  return steps.map((s) => {
    const copy: Record<string, unknown> = { ...s };
    for (const f of TARGET_FIELDS) delete copy[f];
    if (s.workoutSteps) copy.workoutSteps = stripTargets(s.workoutSteps);
    return copy;
  });
}

// warm-up → 6×(400 m interval + 200 m recovery jog with pace + an unpaced walk)
// → open-ended (lap-button, "optional") stride → cool-down ("שחרור").
const FULL_WORKOUT = {
  name: 'אינטרוולים',
  dayOfWeek: 2,
  steps: [
    { order: 1, type: 'warmup', durationType: 'time', durationValue: 900, targetType: 'pace', targetPaceMinPerKm: 340, notes: 'חימום' },
    {
      order: 2,
      type: 'interval',
      durationType: 'open',
      targetType: 'no_target',
      repeatCount: 6,
      repeatSteps: [
        { order: 1, type: 'interval', durationType: 'distance', durationValue: 400, targetType: 'pace', targetPaceMinPerKm: 245 },
        { order: 2, type: 'recovery', durationType: 'distance', durationValue: 200, targetType: 'pace', targetPaceMinPerKm: 360 },
        { order: 3, type: 'rest', durationType: 'time', durationValue: 30, targetType: 'no_target', notes: 'הליכה' },
      ],
    },
    { order: 3, type: 'active', durationType: 'open', targetType: 'pace', targetZone: 'tempo', notes: 'אופציונלי' },
    { order: 4, type: 'cooldown', durationType: 'distance', durationValue: 2000, targetType: 'pace', targetPaceMinPerKm: 360, targetPaceMaxPerKm: 330, notes: 'שחרור' },
  ],
} as unknown as ParsedWorkout;

describe('convertToGarminWorkout — paceTarget on/off over a full workout', () => {
  const off = convertToGarminWorkout(FULL_WORKOUT, paceProfile).workoutSegments[0].workoutSteps;
  const offExplicit = convertToGarminWorkout(FULL_WORKOUT, paceProfile, { paceTarget: false }).workoutSegments[0].workoutSteps;
  const on = convertToGarminWorkout(FULL_WORKOUT, paceProfile, { paceTarget: true }).workoutSegments[0].workoutSteps;

  function flatten(steps: typeof on): typeof on {
    return steps.flatMap((s) => [s, ...(s.workoutSteps ? flatten(s.workoutSteps) : [])]);
  }

  it('paceTarget:false is identical to omitting the option', () => {
    expect(offExplicit).toEqual(off);
  });

  it('off: every step, nested ones included, is no.target with no target values', () => {
    for (const s of flatten(off)) {
      expect(s.targetType).toEqual({ workoutTargetTypeId: 1, workoutTargetTypeKey: 'no.target' });
      expect(s.targetValueOne).toBeUndefined();
      expect(s.targetValueTwo).toBeUndefined();
    }
  });

  it('on vs off differ only in the target fields: durations, distances, numbering and text are unchanged', () => {
    expect(stripTargets(on)).toEqual(stripTargets(off));
  });

  it('keeps distances and times as end conditions either way', () => {
    for (const steps of [off, on]) {
      const [warm, rep, stride, cool] = steps;
      expect(warm.endCondition.conditionTypeKey).toBe('time');
      expect(warm.endConditionValue).toBe(900);
      expect(rep.numberOfIterations).toBe(6);
      expect(rep.endConditionValue).toBe(6);
      expect(rep.workoutSteps!.map((c) => [c.endCondition.conditionTypeKey, c.endConditionValue])).toEqual([
        ['distance', 400],
        ['distance', 200],
        ['time', 30],
      ]);
      expect(stride.endCondition.conditionTypeKey).toBe('lap.button');
      expect(stride.endConditionValue).toBeUndefined();
      expect(cool.endCondition.conditionTypeKey).toBe('distance');
      expect(cool.endConditionValue).toBe(2000);
    }
  });

  it('on: the repeat group itself never carries a pace target', () => {
    expect(on[1].type).toBe('RepeatGroupDTO');
    expect(on[1].targetType.workoutTargetTypeKey).toBe('no.target');
    expect(on[1].targetValueOne).toBeUndefined();
  });

  it('on: every pace.zone step has targetValueOne (faster, higher m/s) above targetValueTwo (slower)', () => {
    const zoned = flatten(on).filter((s) => s.targetType.workoutTargetTypeKey === 'pace.zone');
    // warm-up, interval, stride, cool-down. The recovery jog prints its pace but never
    // beeps (owner, 2026-12-22: recovery/rest steps carry no target).
    expect(zoned).toHaveLength(4);
    for (const s of zoned) {
      expect(s.targetType.workoutTargetTypeId).toBe(6);
      expect(s.targetValueOne).toBeGreaterThan(s.targetValueTwo!);
    }
  });

  it('on: the warm-up gets the ±5% easy band', () => {
    expect(on[0].targetValueOne).toBeCloseTo(paceToMetersPerSecond(323));
    expect(on[0].targetValueTwo).toBeCloseTo(paceToMetersPerSecond(357));
  });

  it('on: the interval in the repeat gets ±1.5% — 4:05 → 4:01–4:09 (spec §3.8 example)', () => {
    const interval = on[1].workoutSteps![0];
    expect(interval.targetValueOne).toBeCloseTo(paceToMetersPerSecond(241));
    expect(interval.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(249));
    expect(interval.targetValueOne).toBeCloseTo(1000 / 241, 6); // m/s, not s/km
  });

  it('on: a paced recovery jog inside a repeat carries NO zone (no beep between reps), pace kept as text', () => {
    const jog = on[1].workoutSteps![1];
    expect(jog.targetType.workoutTargetTypeKey).toBe('no.target');
    expect(jog.targetValueOne).toBeUndefined();
    expect(jog.targetValueTwo).toBeUndefined();
    expect(jog.description).toBe('6:00');
  });

  it('on: the unpaced walk inside the repeat stays no.target', () => {
    const walk = on[1].workoutSteps![2];
    expect(walk.targetType.workoutTargetTypeKey).toBe('no.target');
    expect(walk.targetValueOne).toBeUndefined();
    expect(walk.description).toBe('הליכה');
  });

  it('on: an open-ended zone-only step gets the zone table range', () => {
    expect(on[2].targetValueOne).toBeCloseTo(paceToMetersPerSecond(280));
    expect(on[2].targetValueTwo).toBeCloseTo(paceToMetersPerSecond(300));
  });

  it('on: a cool-down range written slow→fast is still sent fast→slow', () => {
    expect(on[3].targetValueOne).toBeCloseTo(paceToMetersPerSecond(330));
    expect(on[3].targetValueTwo).toBeCloseTo(paceToMetersPerSecond(360));
    expect(on[3].description).toBe('6:00-5:30 שחרור');
  });
});

describe('convertToGarminWorkout — paceTarget:true per-step edges', () => {
  it('an unzoned "active" step is work (±1.5%) inside a repeat and easy (±5%) outside one', () => {
    const outside = convertSingle({ type: 'active', targetPaceMinPerKm: 200 }, { paceTarget: true });
    expect(outside.targetValueOne).toBeCloseTo(paceToMetersPerSecond(190));
    expect(outside.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(210));

    const rep = convertSingle(
      {
        targetType: 'no_target',
        durationType: 'open',
        repeatCount: 3,
        repeatSteps: [{ order: 1, type: 'active', durationType: 'time', durationValue: 60, targetType: 'pace', targetPaceMinPerKm: 200 } as WorkoutStep],
      },
      { paceTarget: true }
    );
    const inside = rep.workoutSteps![0];
    expect(inside.targetValueOne).toBeCloseTo(paceToMetersPerSecond(197));
    expect(inside.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(203));
  });

  it('an "active" step with a work zone is work (±1.5%) even outside a repeat', () => {
    const s = convertSingle({ type: 'active', targetZone: 'threshold', targetPaceMinPerKm: 280 }, { paceTarget: true });
    expect(s.targetValueOne).toBeCloseTo(paceToMetersPerSecond(276));
    expect(s.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(284));
  });

  it('a range with min === max is treated as a single pace and gets a band', () => {
    const s = convertSingle({ targetPaceMinPerKm: 200, targetPaceMaxPerKm: 200 }, { paceTarget: true });
    expect(s.targetValueOne).toBeCloseTo(paceToMetersPerSecond(197));
    expect(s.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(203));
  });

  it('a numeric pace wins over the zone when both are set', () => {
    const s = convertSingle({ targetPaceMinPerKm: 200, targetZone: 'easy' }, { paceTarget: true });
    expect(s.targetValueOne).toBeCloseTo(paceToMetersPerSecond(197));
    expect(s.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(203));
  });

  it('a pace step with no pace and no zone stays no.target, with no description', () => {
    const s = convertSingle({ targetPaceMinPerKm: undefined, notes: undefined }, { paceTarget: true });
    expect(s.targetType.workoutTargetTypeKey).toBe('no.target');
    expect(s.targetValueOne).toBeUndefined();
    expect(s.description).toBeUndefined();
  });

  it('a heart-rate step never gets a pace target, even with a pace on it', () => {
    const s = convertSingle({ targetType: 'heart_rate', targetPaceMinPerKm: 200, targetHrMinPct: 70, targetHrMaxPct: 80 }, { paceTarget: true });
    expect(s.targetType.workoutTargetTypeKey).toBe('no.target');
    expect(s.targetValueOne).toBeUndefined();
    expect(s.targetValueTwo).toBeUndefined();
  });

  // A step that carries only the slow end is banded around that pace, like a single
  // pace (native#316; #1208 pinned it as getting no target).
  it('a step with only targetPaceMaxPerKm gets a pace band around it, and its label', () => {
    const s = convertSingle({ type: 'cooldown', targetPaceMinPerKm: undefined, targetPaceMaxPerKm: 300, notes: undefined }, { paceTarget: true });
    expect(s.targetType).toEqual({ workoutTargetTypeId: 6, workoutTargetTypeKey: 'pace.zone' });
    // ±5% on an easy (cool-down) step: 4:45–5:15, faster bound first.
    expect(s.targetValueOne).toBeCloseTo(paceToMetersPerSecond(285));
    expect(s.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(315));
    expect(s.targetValueOne!).toBeGreaterThan(s.targetValueTwo!);
    expect(s.description).toBe('5:00');
  });

  it('a max-only work step gets the ±1.5% band, same as a min-only one', () => {
    const maxOnly = convertSingle({ type: 'interval', targetPaceMinPerKm: undefined, targetPaceMaxPerKm: 200 }, { paceTarget: true });
    const minOnly = convertSingle({ type: 'interval', targetPaceMinPerKm: 200 }, { paceTarget: true });
    expect(maxOnly.targetValueOne).toBeCloseTo(paceToMetersPerSecond(197));
    expect(maxOnly.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(203));
    expect([maxOnly.targetValueOne, maxOnly.targetValueTwo]).toEqual([minOnly.targetValueOne, minOnly.targetValueTwo]);
  });

  it('a max-only step without paceTarget stays no.target but still shows its pace', () => {
    const s = convertSingle({ targetPaceMinPerKm: undefined, targetPaceMaxPerKm: 300, notes: 'ג׳ל' });
    expect(s.targetType.workoutTargetTypeKey).toBe('no.target');
    expect(s.targetValueOne).toBeUndefined();
    expect(s.description).toBe('5:00 ג׳ל');
  });

  it('a max of 0 or below is still no target', () => {
    for (const max of [0, -10]) {
      const s = convertSingle({ targetPaceMinPerKm: undefined, targetPaceMaxPerKm: max, notes: undefined }, { paceTarget: true });
      expect(s.targetType.workoutTargetTypeKey).toBe('no.target');
      expect(s.targetValueOne).toBeUndefined();
      expect(s.description).toBeUndefined();
    }
  });

  it('a max-only step on a heart-rate step never gets a pace target', () => {
    const s = convertSingle({ targetType: 'heart_rate', targetPaceMinPerKm: undefined, targetPaceMaxPerKm: 300 }, { paceTarget: true });
    expect(s.targetType.workoutTargetTypeKey).toBe('no.target');
  });

  // Stored pack copies are narrowed to their own pace (see watchPaces.test.ts), so the
  // note here carries only "3:30" plus the cue.
  it('a club-week step keeps all three packs on screen and targets only its own pace', () => {
    const s = convertSingle(
      {
        targetPaceMinPerKm: 210,
        groupPaces: [{ min: 210, max: 210 }, { min: 220, max: 220 }, { min: 230, max: 230 }],
        notes: '3:30 ג׳ל',
      },
      { paceTarget: true }
    );
    expect(s.description).toBe('3:30 (3:40) ((3:50)) ג׳ל');
    expect(s.targetValueOne).toBeCloseTo(paceToMetersPerSecond(207));
    expect(s.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(213));
  });

  // The converter never parses a pace string: the target comes from the numeric
  // field, and notes are only screen text. So an out-of-range "4:75" typed into a
  // note passes straight through as text (the /\d+:\d{2}/ "notes have a pace"
  // check matches it) and does not affect the target. parsePaceString('4:75')
  // accepting 60+ seconds is a separate bug, already pinned with it.fails in
  // src/lib/garmin/__tests__/pace.test.ts — not duplicated here.
  it('notes "4:75" are kept verbatim as screen text and do not change the numeric target', () => {
    for (const opts of [undefined, { paceTarget: true }]) {
      const s = convertSingle({ targetPaceMinPerKm: 275, notes: '4:75' }, opts);
      expect(s.description).toBe('4:75');
    }
    const on = convertSingle({ targetPaceMinPerKm: 275, notes: '4:75' }, { paceTarget: true });
    expect(on.targetValueOne).toBeCloseTo(paceToMetersPerSecond(271));
    expect(on.targetValueTwo).toBeCloseTo(paceToMetersPerSecond(279));
  });

  it('a zero durationValue leaves endConditionValue unset either way', () => {
    for (const opts of [undefined, { paceTarget: true }]) {
      const s = convertSingle({ durationType: 'distance', durationValue: 0, targetPaceMinPerKm: 200 }, opts);
      expect(s.endCondition.conditionTypeKey).toBe('distance');
      expect(s.endConditionValue).toBeUndefined();
    }
  });
});
