import { describe, it, expect, vi } from 'vitest';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { parsePlanDays, weekQuality } from '@/lib/quality-session/plan-days';

const step = (s: Partial<WorkoutStep>) => ({ targetType: 'no_target', durationType: 'time', durationValue: 60, ...s }) as WorkoutStep;
const set = (n: number, m: number, pace: number) => step({
  type: 'interval', repeatCount: n, durationValue: undefined,
  repeatSteps: [step({ type: 'interval', durationType: 'distance', durationValue: m, targetType: 'pace', targetPaceMinPerKm: pace }), step({ type: 'rest', durationValue: 90 })],
});
const w = (o: Partial<ParsedWorkout>) => ({ name: '', steps: [], partKind: 'single', ...o }) as ParsedWorkout;

// The week of 2026-10-04 as parsed: Tuesday is the club's biggest session of the
// week (12 × 1 km), saved optional because its note offers evening strength.
const sunday = w({ dayOfWeek: 0, name: 'יום ראשון', steps: [step({ type: 'warmup', durationValue: 900 }), set(10, 400, 200), set(10, 400, 200)] });
const tuesday = w({
  dayOfWeek: 2, name: 'שלישי', description: 'אופציה לאימון כוח בערב', optional: true,
  steps: [step({ type: 'warmup', durationType: 'distance', durationValue: 5000 }), set(3, 300, 195), set(12, 1000, 190), step({ type: 'active', durationType: 'distance', durationValue: 1000 })],
});
const monday = [w({ dayOfWeek: 1, name: 'שני', partKind: 'morning', steps: [step({ type: 'active', durationType: 'distance', durationValue: 12000 })] }),
  w({ dayOfWeek: 1, name: 'שני - ערב אופציה', partKind: 'evening', optional: true, steps: [set(6, 200, 200)] })];
const week = [sunday, ...monday, tuesday];

const db = (plan: ParsedWorkout[], settings: Record<string, string>) => ({
  from: (t: string) => {
    let key = '';
    const q: Record<string, unknown> = {};
    for (const k of ['select', 'is', 'order', 'limit']) q[k] = () => q;
    q.eq = (col: string, v: string) => { if (col === 'key') key = v; return q; };
    q.maybeSingle = async () => ({
      data: t === 'app_settings' ? (settings[key] ? { value: settings[key] } : null) : { parsed_workouts: { group1: { workouts: plan } } },
      error: null,
    });
    return q;
  },
});

describe('the week\'s quality days', () => {
  it('detects Sunday, and suggests the optional Tuesday instead of dropping it', () => {
    expect(weekQuality([week], undefined)).toEqual({ auto: [0], suggested: [2], days: [0], manual: false });
  });

  it('an evening extra is never a quality day or a suggestion', () => {
    expect(weekQuality([monday], undefined)).toMatchObject({ auto: [], suggested: [] });
  });

  it('a pick replaces the detection, including turning a detected day off', () => {
    expect(weekQuality([week], [2])).toEqual({ auto: [0], suggested: [2], days: [2], manual: true });
    expect(weekQuality([week], [])).toMatchObject({ days: [], manual: true });
  });

  it('reads only well-formed picks', () => {
    expect(parsePlanDays('{"2026-10-04":[2,0,2,9,"x"],"bad":[1]}')).toEqual({ '2026-10-04': [0, 2] });
    expect(parsePlanDays('["2026-10-02"]')).toEqual({});
    expect(parsePlanDays(null)).toEqual({});
  });

  it('the push and the screen follow the pick', async () => {
    const { loadQualityWorkout, planTargets } = await import('@/lib/quality-session/server');
    const tue = '2026-10-06', sun = '2026-10-04';
    // Not picked: today's behaviour, Tuesday is lost to its note.
    expect(await loadQualityWorkout(db(week, {}) as never, tue)).toBeNull();
    expect(await loadQualityWorkout(db(week, {}) as never, sun)).toMatchObject({ type: 'intervals' });
    const picked = { quality_plan_days: JSON.stringify({ [sun]: [2] }) };
    expect(await loadQualityWorkout(db(week, picked) as never, tue)).toEqual({ name: 'שלישי', type: 'intervals' });
    // Sunday was taken off by the pick.
    expect(await loadQualityWorkout(db(week, picked) as never, sun)).toBeNull();
    // A pick for another week changes nothing here.
    expect(await loadQualityWorkout(db(week, { quality_plan_days: '{"2026-09-27":[2]}' }) as never, tue)).toBeNull();
    // A special day still counts inside a picked week.
    expect(await loadQualityWorkout(db(week, { ...picked, quality_special_days: JSON.stringify([sun]) }) as never, sun)).toMatchObject({ special: true });
    // The marked optional morning brings its targets, so the scatter has its line.
    const stored = { group1: { workouts: week } };
    expect(planTargets(stored, 2)[1]).toBeUndefined();
    expect(planTargets(stored, 2, true)[1]).toHaveLength(15);
  });
});

describe('important_workout_mark: the marks are the one source of a marked week', () => {
  const tue = '2026-10-06', sun = '2026-10-04', sat = '2026-10-10';
  const long = w({ dayOfWeek: 6, name: 'long', steps: [step({ type: 'active', durationType: 'distance', durationValue: 24000 })] });
  const mark = (o: ParsedWorkout, important: boolean) => ({ ...o, important });
  /** `sw`: the switch's club row; 'down' = it can't be read. */
  const withSwitch = (plan: ParsedWorkout[], settings: Record<string, string>, sw: boolean | null | 'down') => {
    const base = db(plan, settings);
    let reads = 0;
    const rows = { data: sw === null || sw === 'down' ? [] : [{ feature: 'important_workout_mark', scope_type: 'club', scope_id: '*', enabled: sw }], error: sw === 'down' ? { code: '57014', message: 'timeout' } : null };
    const q: Record<string, unknown> = { then: (ok: (v: unknown) => void) => { reads++; ok(rows); } };
    for (const k of ['select', 'in', 'eq']) q[k] = () => q;
    return { client: { from: (t: string) => (t === 'feature_enablements' ? q : base.from(t)) } as never, reads: () => reads };
  };
  const days = async (plan: ParsedWorkout[], settings: Record<string, string>, sw: boolean | null | 'down') => {
    const { loadQualityWorkout } = await import('@/lib/quality-session/server');
    const { client } = withSwitch(plan, settings, sw);
    return Promise.all([sun, tue, sat].map(async (d) => (await loadQualityWorkout(client, d))?.name ?? null));
  };
  const marked = [mark(sunday, false), ...monday.map((x) => mark(x, true)), mark(tuesday, true), mark(long, false)];
  const pickedSunday = { quality_plan_days: JSON.stringify({ [sun]: [0] }) };

  it('on: the marked days, not the picked ones, not what looks like one, and a long run only when it is marked', async () => {
    expect(await days(marked, pickedSunday, true)).toEqual([null, 'שלישי', null]);
    expect(await days([mark(sunday, false), mark(long, true)], {}, true)).toEqual([null, null, 'long']);
    expect(await days(marked, { quality_special_days: JSON.stringify([sun]) }, true)).toEqual(['יום ראשון', 'שלישי', null]);
  });
  it('on, and a marked evening alone: no morning to photograph', async () => {
    const { markedDaysOf } = await import('@/lib/quality-session/plan-days');
    expect(markedDaysOf([[mark(monday[1], true)]])).toEqual([]);
  });
  it.each([false, null])('switch %s: a marked week goes on exactly as before', async (sw) => {
    const plain = [sunday, ...monday, tuesday, long];
    for (const settings of [{}, pickedSunday]) expect(await days(marked, settings, sw)).toEqual(await days(plain, settings, sw));
  });
  it('on, a week without marks: as before, and the switch is not even read', async () => {
    const { loadQualityWorkout } = await import('@/lib/quality-session/server');
    const { client, reads } = withSwitch(week, {}, true);
    expect((await loadQualityWorkout(client, sun))?.name).toBe('יום ראשון');
    expect(reads()).toBe(0);
  });
  it('the switch not read: the days as before the marks, logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {}), error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await days(marked, {}, 'down')).toEqual(await days(marked, {}, false));
    expect(warn.mock.calls.length + error.mock.calls.length).toBeGreaterThan(0);
  });
});
