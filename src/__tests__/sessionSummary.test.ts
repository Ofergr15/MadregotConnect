import { describe, expect, it, vi } from 'vitest';
import { classifyWorkout, sessionFrame, sessionHeadline } from '@/lib/plans/session-summary';
import { LATIN_UNITS } from '@/lib/plans/step-display';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
const { buildWeekSessions } = await import('@/lib/plans/workout-parsing');
const { qualityWorkout } = await import('@/lib/quality-session/server');

// The shapes here are the real week of 2026-09-06 (group ❶), reduced to the
// parts each assertion is about. Every one of them was rendered wrong before:
// see the comments on `classifyWorkout` and `sessionHeadline`.

const FRAME = { ...LATIN_UNITS, warmup: 'W/U', cooldown: 'C/D' };

const step = (o: Partial<WorkoutStep>): WorkoutStep => ({
  order: 1, type: 'active', durationType: 'time', targetType: 'no_target', ...o,
});

const km = (value: number, o: Partial<WorkoutStep> = {}) =>
  step({ durationType: 'distance', durationValue: value * 1000, ...o });

const workout = (name: string, steps: WorkoutStep[], o: Partial<ParsedWorkout> = {}): ParsedWorkout =>
  ({ dayOfWeek: 0, name, steps, ...o });

/** 8 × (15 s hard / 45 s walk) — the strides Sunday and Saturday end on. */
const strides = (count: number) => step({
  repeatCount: count,
  repeatSteps: [
    step({ type: 'interval', durationValue: 15, notes: 'מתגברת' }),
    step({ type: 'rest', durationValue: 45, notes: 'הליכה' }),
  ],
});

describe('classifyWorkout', () => {
  it('takes the coach\'s word for it', () => {
    expect(classifyWorkout(workout('יום שישי - ITALIAN MEDIO', [km(20)]))).toBe('tempo');
    expect(classifyWorkout(workout('Fartlek 20/40', [km(10)]))).toBe('fartlek');
    expect(classifyWorkout(workout('פארטלק 20/40', [km(10)]))).toBe('fartlek');
    expect(classifyWorkout(workout('פרטלק 20/40', [km(10)]))).toBe('fartlek');
    expect(classifyWorkout(workout('Pyramid session', [km(10)]))).toBe('intervals');
  });

  it('does not call a long run "intervals" for finishing with strides', () => {
    // Sunday: 20 km at 4:25 plus eight 15-second strides. Eight minutes of a
    // 107-minute run. This is the session that used to be headlined "8x0:15".
    const sunday = workout('יום ראשון', [
      step({ type: 'warmup', durationType: 'distance', durationValue: 2000 }),
      km(20, { targetPaceMinPerKm: 265 }),
      strides(8),
    ]);
    expect(classifyWorkout(sunday)).toBe('long_run');
  });

  it('calls a 21 km rep session "intervals", not a long run', () => {
    // Tuesday morning is over the 20 km long-run line and is still an interval
    // session. Distance is therefore the LAST question asked, not the first.
    const tuesday = workout('יום שלישי - בוקר', [
      step({ type: 'warmup', durationType: 'distance', durationValue: 4000 }),
      step({ repeatCount: 2, repeatSteps: [km(2, { type: 'interval', targetPaceMinPerKm: 215 })] }),
      step({ repeatCount: 2, repeatSteps: [km(2, { type: 'interval', targetPaceMinPerKm: 210 })] }),
      step({ repeatCount: 2, repeatSteps: [km(2, { type: 'interval', targetPaceMinPerKm: 205 })] }),
      step({ repeatCount: 5, repeatSteps: [step({ type: 'interval', durationType: 'distance', durationValue: 300 })] }),
    ]);
    expect(classifyWorkout(tuesday)).toBe('intervals');
  });

  // Round 16: a session named only by its date, written "חימום + 10 ק״מ בקצב", used to fall
  // through to easy — so the quality name, the plan type and the score ring all skipped it.
  describe('a sustained block faster than easy is tempo', () => {
    const WEEK_EASY = { min: 290, max: 330 }; // the club's 4:50–5:30

    const dateNamedTempo = (paceMin = 265, paceMax = 275) => workout('יום ראשון', [
      step({ type: 'warmup', durationType: 'distance', durationValue: 2000, targetZone: 'easy' }),
      km(10, { targetType: 'pace', targetPaceMinPerKm: paceMin, targetPaceMaxPerKm: paceMax }),
    ]);

    it('against the week\'s easy band', () => {
      expect(classifyWorkout(dateNamedTempo(), { easyBand: WEEK_EASY })).toBe('tempo');
    });

    it('without the week, against the session\'s own warm-up pace', () => {
      const w = workout('יום שלישי', [
        km(2, { type: 'warmup', targetPaceMinPerKm: 310, targetPaceMaxPerKm: 330 }),
        km(8, { targetPaceMinPerKm: 250, targetPaceMaxPerKm: 260 }),
        km(2, { type: 'cooldown', targetPaceMinPerKm: 310, targetPaceMaxPerKm: 330 }),
      ]);
      expect(classifyWorkout(w)).toBe('tempo');
    });

    it('with no easy pace written anywhere, against the global default', () => {
      expect(classifyWorkout(dateNamedTempo())).toBe('tempo');
    });

    it('from a work zone, with no pace at all', () => {
      const w = workout('יום חמישי', [
        step({ type: 'warmup', durationType: 'distance', durationValue: 2000 }),
        km(8, { targetType: 'pace', targetZone: 'marathon_pace' }),
      ]);
      expect(classifyWorkout(w)).toBe('tempo');
    });

    it('leaves an easy run at the easy band easy', () => {
      const easy = workout('יום שני', [km(12, { targetPaceMinPerKm: 290, targetPaceMaxPerKm: 330 })]);
      expect(classifyWorkout(easy, { easyBand: WEEK_EASY })).toBe('easy');
      expect(classifyWorkout(easy)).toBe('easy');
    });

    it('leaves a gently faster second half easy (not clear of its own easy pace)', () => {
      const w = workout('יום רביעי', [
        km(5, { type: 'warmup', targetPaceMinPerKm: 320, targetPaceMaxPerKm: 330 }),
        km(5, { targetPaceMinPerKm: 300, targetPaceMaxPerKm: 310 }),
      ]);
      expect(classifyWorkout(w)).toBe('easy');
    });

    it('does not count a fast warm-up or cool-down', () => {
      const w = workout('יום שישי', [
        km(3, { type: 'warmup', targetPaceMinPerKm: 250, targetPaceMaxPerKm: 260 }),
        km(9, { targetPaceMinPerKm: 300, targetPaceMaxPerKm: 330 }),
      ]);
      expect(classifyWorkout(w, { easyBand: WEEK_EASY })).toBe('easy');
    });

    it('needs a real slab of the session, not a short pickup', () => {
      const w = workout('יום ראשון', [
        km(12, { targetPaceMinPerKm: 300, targetPaceMaxPerKm: 330 }),
        km(1, { targetPaceMinPerKm: 250, targetPaceMaxPerKm: 260 }),
      ]);
      expect(classifyWorkout(w, { easyBand: WEEK_EASY })).toBe('easy');
    });

    it('keeps a 20 km+ run with a marathon-pace block the long run', () => {
      const w = workout('יום שישי', [
        km(2, { type: 'warmup' }),
        km(20, { targetPaceMinPerKm: 265, targetPaceMaxPerKm: 270 }),
      ]);
      expect(classifyWorkout(w, { easyBand: WEEK_EASY })).toBe('long_run');
    });

    it('the name still wins', () => {
      expect(classifyWorkout(workout('ריצת שחרור', dateNamedTempo().steps), { easyBand: WEEK_EASY })).toBe('easy');
    });
  });

  it('falls back to easy with nothing to go on', () => {
    expect(classifyWorkout(workout('יום שני', []))).toBe('easy');
  });
});

describe('sessionHeadline', () => {
  it('names the biggest block, not the first repeat it finds', () => {
    const sunday = [
      step({ type: 'warmup', durationType: 'distance', durationValue: 2000 }),
      km(20, { targetPaceMinPerKm: 265 }),
      strides(8),
    ];
    expect(sessionHeadline(sunday, LATIN_UNITS)).toBe('20 km');
  });

  it('keeps the inner count of a ladder of sets', () => {
    // Three sets of two reps, at 3:35 / 3:30 / 3:25. "3 × 2 km" would be a third
    // of the work; "6 × 2 km" would be a set structure the program doesn't have.
    const main = [
      step({ repeatCount: 2, repeatSteps: [km(2, { type: 'interval', targetPaceMinPerKm: 215 })] }),
      step({ repeatCount: 2, repeatSteps: [km(2, { type: 'interval', targetPaceMinPerKm: 210 })] }),
      step({ repeatCount: 2, repeatSteps: [km(2, { type: 'interval', targetPaceMinPerKm: 205 })] }),
    ];
    expect(sessionHeadline(main, LATIN_UNITS)).toBe('3 × (2 × 2 km)');
  });

  it('names a plain repeat block by its working leg', () => {
    const evening = [step({
      repeatCount: 20,
      repeatSteps: [
        step({ type: 'interval', durationType: 'distance', durationValue: 500, targetPaceMinPerKm: 205 }),
        step({ type: 'recovery', durationValue: 60, notes: 'ג׳וג' }),
      ],
    })];
    expect(sessionHeadline(evening, LATIN_UNITS)).toBe('20 × 500 m');
  });

  it('uses the note when the whole prescription is prose', () => {
    // Monday evening has no metric of any kind — it used to render as one word.
    const prose = [step({ durationType: 'open', notes: 'אופציה ל30-40 דק׳ קל בערב / כוח' })];
    expect(sessionHeadline(prose, LATIN_UNITS)).toBe('אופציה ל30-40 דק׳ קל בערב / כוח');
  });

  it('is empty with no steps, so the caller can fall back to the name', () => {
    expect(sessionHeadline([], LATIN_UNITS)).toBe('');
  });
});

describe('sessionFrame', () => {
  it('names the warm-up and the jog home by distance', () => {
    const friday = [
      step({ type: 'warmup', durationType: 'distance', durationValue: 2000 }),
      km(20, { targetPaceMinPerKm: 240 }),
      step({ type: 'cooldown', durationType: 'distance', durationValue: 2000 }),
    ];
    expect(sessionFrame(friday, FRAME)).toBe('W/U 2 km · C/D 2 km');
  });

  it('names the other sets and stops at two', () => {
    const tuesday = [
      step({ type: 'warmup', durationType: 'distance', durationValue: 4000 }),
      km(6, { type: 'interval', targetPaceMinPerKm: 215 }),
      step({ repeatCount: 5, repeatSteps: [step({ type: 'interval', durationType: 'distance', durationValue: 300 })] }),
      strides(4),
      step({ repeatCount: 3, repeatSteps: [step({ type: 'interval', durationValue: 20 })] }),
    ];
    const frame = sessionFrame(tuesday, FRAME);
    expect(frame).toBe('5 × 300 m · 4 × 15 s · W/U 4 km');
  });

  it('leaves out a jog that is neither reps nor a real slab of the session', () => {
    // The 1 km float in the middle of Tuesday morning: 5% of the session at
    // 5:00–5:30, which must not sit beside the 2 km reps as if it were work.
    const withFiller = [
      km(12, { type: 'interval', targetPaceMinPerKm: 240 }),
      km(1, { targetPaceMinPerKm: 320 }),
      step({ repeatCount: 5, repeatSteps: [step({ type: 'interval', durationType: 'distance', durationValue: 300 })] }),
    ];
    expect(sessionFrame(withFiller, FRAME)).toBe('5 × 300 m');
  });

  it('says the same 5 km once, not twice', () => {
    const friday = [
      km(5, { targetPaceMinPerKm: 280, targetPaceMaxPerKm: 300 }),
      km(20, { type: 'interval', targetPaceMinPerKm: 240 }),
      km(5, { targetPaceMinPerKm: 280, targetPaceMaxPerKm: 300 }),
    ];
    expect(sessionFrame(friday, FRAME)).toBe('5 km');
  });
});

// Round 16: what api/dashboard/weekly (`sessions[].type`) and the quality name read.
describe('date-named tempo through the week builders', () => {
  const easyDay = (dow: number) => workout('יום', [km(12, { targetPaceMinPerKm: 290, targetPaceMaxPerKm: 330 })], { dayOfWeek: dow });
  const tempoDay = workout('יום ראשון', [
    step({ type: 'warmup', durationType: 'distance', durationValue: 2000, targetZone: 'easy' }),
    km(10, { targetType: 'pace', targetPaceMinPerKm: 265, targetPaceMaxPerKm: 275 }),
  ], { dayOfWeek: 0 });

  it('types the session tempo in the week, and leaves the easy days easy', () => {
    const sessions = buildWeekSessions([tempoDay, easyDay(1), easyDay(3)]);
    expect(sessions.map((s) => s.type)).toEqual(['tempo', 'easy', 'easy']);
  });

  it('makes it the day\'s quality session', () => {
    expect(qualityWorkout([tempoDay, easyDay(1)], 0)).toEqual({ name: 'יום ראשון', type: 'tempo' });
    expect(qualityWorkout([tempoDay, easyDay(1)], 1)).toBeNull();
  });
});
