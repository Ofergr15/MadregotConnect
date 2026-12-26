import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParsedWorkout } from '@/lib/ai/types';
import { expectIosContract } from './helpers/ios-contract';

// GET /api/activities?include=plan_kind: a run that matched a planned workout says what the PLAN
// calls it. The two days of the ticket (a quality Tuesday and an easy Saturday, both past 18 km)
// were shown as "long" by the run's km alone. Synthetic plan and runs.
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ matches: [] as Record<string, unknown>[], fail: '' as string, read: [] as string[], twice: false }));

const step = (order: number, type: string, meters: number, more: Row = {}) =>
  ({ order, type, durationType: 'distance', durationValue: meters, targetType: 'no_target', ...more });
const group = (easyKm: number) => ({ workouts: [
  { dayOfWeek: 0, name: 'יום ראשון', steps: [step(1, 'active', 26000)] },
  { dayOfWeek: 2, name: 'יום שלישי - בוקר', steps: [
    step(1, 'warmup', 3000), step(2, 'warmup', 1000, { notes: 'מתגברות' }),
    { ...step(3, 'interval', 0), repeatCount: 10, repeatSteps: [step(1, 'interval', 1200), step(2, 'recovery', 300)] },
    step(4, 'cooldown', 2000)] },
  { dayOfWeek: 6, name: 'יום שבת', steps: [step(1, 'active', easyKm * 1000)] },
] });
/** The key the plan's normalizer gives a day's only session. */
const KEY = (day: number) => `day-${day}-part-1-single`;
const PLANS = [{ id: 'w1', parsed_workouts: { group1: group(24), group2: group(18), group3: group(14) } }];
const run = (id: string, day: string, km: number) => ({
  id, athlete_id: 'me', activity_name: 'ריצת בוקר', start_time: `${day}T05:30:00`, distance: km * 1000,
  duration: 6000, moving_duration: 5900, average_pace: 290, athletes: { name: 'Me' }, source: 'garmin',
});
const COPY = { ...run('copy', '2026-12-22', 21.1), source: 'strava' };
const RUNS: Row[] = [run('tue', '2026-12-22', 21.3), run('sun', '2026-12-20', 26), run('sat', '2026-12-19', 18.6), run('own', '2026-12-18', 19)];
const match = (activity_id: string, workout_key: string, group_number: number | null = 2) =>
  ({ activity_id, weekly_plan_id: 'w1', workout_key, group_number });

function from(table: string) {
  state.read.push(table);
  const b: Row = {};
  for (const m of ['select', 'order', 'limit', 'eq', 'gte', 'lt', 'in', 'not', 'neq']) b[m] = () => b;
  const data = table === 'activity_plan_matches' ? state.matches : table === 'weekly_plans' ? PLANS : table === 'athlete_activities' ? (state.twice ? [COPY, ...RUNS] : RUNS) : [];
  const answer = state.fail === table ? { data: null, error: { message: 'x' } } : { data, error: null };
  b.then = (ok: (v: unknown) => unknown) => Promise.resolve(answer).then(ok);
  return b;
}
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from }) }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  requireCallerForAthlete: async () => ({ denied: null, caller: { athleteId: 'me', isStaff: false, isSuperUser: false } }),
}));
const { GET } = await import('@/app/api/activities/route');
const { planKindOf } = await import('@/lib/plans/run-plan-kind');
const { planEstimateOptions } = await import('@/lib/plans/step-estimate');
const kinds = async (include: string | null) => {
  const res = await GET(new Request(`http://x/api/activities?athleteId=me&scope=self&shape=list${include ? `&include=${include}` : ''}`));
  const body = await res.json();
  expectIosContract('activities.list', body);
  return Object.fromEntries((body.activities as Row[]).map((a) => [a.id, a.plan_kind]));
};

describe('include=plan_kind', () => {
  beforeEach(() => { state.matches = [match('tue', KEY(2)), match('sun', KEY(0)), match('sat', KEY(6))]; state.fail = ''; state.read = []; state.twice = false; });

  it('names a matched run by the plan: the Tuesday is quality, the Saturday easy', async () => {
    expect(await kinds('plan_kind')).toEqual({ tue: 'quality', sun: 'long', sat: 'easy', own: undefined });
  });
  it('reads the group the run was matched in', async () => {
    state.matches = [match('sat', KEY(6), 1)];
    expect((await kinds('plan_kind')).sat).toBe('long');
    state.matches = [match('sat', KEY(6), null)];
    expect((await kinds('plan_kind')).sat).toBe('easy');
  });
  it('says nothing for a workout that is no longer in the plan', async () => {
    state.matches = [match('tue', KEY(3))];
    expect((await kinds('plan_kind')).tue).toBeUndefined();
  });
  it('says nothing when a read fails, and the list still answers', async () => {
    for (const table of ['activity_plan_matches', 'weekly_plans']) {
      state.fail = table;
      expect(await kinds('plan_kind')).toEqual({ tue: undefined, sun: undefined, sat: undefined, own: undefined });
    }
  });
  it('is not read or said unless asked for', async () => {
    for (const include of [null, 'plan', 'gps']) {
      state.read = [];
      expect(Object.values(await kinds(include)).every((k) => k === undefined)).toBe(true);
      expect(state.read).not.toContain('weekly_plans');
    }
  });
  it('gives a run recorded twice one word, whichever recording has the match, with no extra read', async () => {
    state.twice = true;
    const both = await kinds('plan_kind');
    expect([both.tue, both.copy, both.own]).toEqual(['quality', 'quality', undefined]);
    expect(state.read.filter((t) => t === 'athlete_activities')).toHaveLength(1);
    state.matches = [match('copy', KEY(2))];
    const other = await kinds('plan_kind');
    expect([other.tue, other.copy]).toEqual(['quality', 'quality']);
    // Each matched on its own (two parts of one morning): neither takes the other's.
    state.matches = [match('tue', KEY(2)), match('copy', KEY(6))];
    const own = await kinds('plan_kind');
    expect([own.tue, own.copy]).toEqual(['quality', 'easy']);
  });
});

describe('planKindOf', () => {
  const pace = (min: number, max: number) => ({ targetPaceMinPerKm: min, targetPaceMaxPerKm: max });
  const w = (name: string, km: number, more: Row = {}) =>
    ({ dayOfWeek: 1, name, steps: [step(1, 'active', km * 1000)], ...more }) as unknown as ParsedWorkout;

  it("judges by the week's own easy pace, as the plan screen does", () => {
    const block = w('יום ראשון', 0, { steps: [step(1, 'warmup', 3000), step(2, 'active', 10000, pace(285, 285))] });
    const easyDay = w('יום שני', 0, { steps: [step(1, 'active', 10000, pace(300, 330))] });
    const { easyBand } = planEstimateOptions([block, easyDay]);
    expect(planKindOf(block, { easyBand })).toBe('quality');
    expect(planKindOf(block)).toBe('easy'); // without the week: what was wrong
  });
  it('says nothing of a race or a test that reads as easy', () => {
    for (const name of ['מרוץ 10', 'יום המרוץ', 'תחרות', 'מבחן 3000', 'לקראת הטסט', 'Race day', '5k test']) expect(planKindOf(w(name, 10)), name).toBeNull();
    expect(planKindOf(w('יום שישי', 10, { description: 'מבחן 5 ק״מ' }))).toBeNull();
    for (const name of ['latest', 'fastest group', 'trace', 'מבחנים']) expect(planKindOf(w(name, 10)), name).toBe('easy');
    expect(planKindOf(w('טמפו לפני מרוץ', 10))).toBe('quality');
  });
  it('takes "קלה" over the km, and only over the km', () => {
    for (const name of ['קלה', 'ריצה קלה 21', 'שבת קל', '21 ק״מ קל']) expect(planKindOf(w(name, 21)), name).toBe('easy');
    expect(planKindOf(w('יום שבת', 21, { description: 'ריצה קלה' }))).toBe('easy');
    for (const name of ['יום שבת', 'ארוכה קלה', 'Long run קל', 'קלאסי', 'שקל', 'הקלה']) expect(planKindOf(w(name, 21)), name).toBe('long');
    expect(planKindOf(w('שבת', 21, { description: 'קלה', workoutName: 'ארוכה 21' }))).toBe('long');
    // An easy start and 18 km of work is the long run it was.
    expect(planKindOf(w('4 קל ואז 18 בקצב', 0, { steps: [step(1, 'warmup', 4000), step(2, 'active', 18000, pace(250, 255))] }))).toBe('long');
  });
  it('stays long when the words name anything beside the easy running', () => {
    // No pace on the half-marathon block, and a hard end under a quarter of the time: the steps alone read as easy.
    expect(planKindOf(w('14 ק״מ קל + 8 ק״מ בקצב חצי מרתון', 0, { steps: [step(1, 'active', 14000), step(2, 'active', 8000)] }))).toBe('long');
    expect(planKindOf(w('19 ק״מ קל + 3 ק״מ ב-4:00', 0, { steps: [step(1, 'active', 19000), step(2, 'active', 3000, pace(240, 240))] }))).toBe('long');
    for (const name of ['19 ק״מ קל ו-3 ק״מ ב-4:00', '19 קל, 3 ק״מ 4:30', '22 ק״מ קל ב-4:00', '18 קל ואז 4 בקצב', '15 קל ומשם 7 חזק', '18 קל, סיום מהיר',
      '22 קל, 5 אחרונים בינוני', '20 קל 2 סף', '22 קל פרוגרסיבי', '22 קל כולל 6 האצות', '21 קל עם 4x100 בסוף', '20 קל 3 MP', '22 קל בגבעות',
      '14 קל חצי מרתון 8']) expect(planKindOf(w(name, 22)), name).toBe('long');
    expect(planKindOf(w('שבת', 22, { description: '14 ק״מ קל', workoutName: '14 + 8' }))).toBe('long');
  });
  it('stays long for a short name of a pace, a hard part, a pace with a dot, and in a week of quick paces only', () => {
    for (const name of ['14 ק״מ קל / 8 ק״מ HMP', '18 ק״מ קל 4 ק״מ קשה', '19 ק״מ קל 3 ק״מ ב-4.00', '18 ק״מ קל אח״כ 4 ק״מ', '18 ק״מ קל ו־4 ק״מ',
      '4.20 ק״מ קל']) expect(planKindOf(w(name, 22)), name).toBe('long');
    expect(planKindOf(w('22 ק״מ קל ב-4:10', 22), { easyBand: { min: 250, max: 290 } })).toBe('long');
    // A distance with a dot is no quick pace.
    for (const name of ['21.10 ק״מ קל', '21.1 ק״מ קל']) expect(planKindOf(w(name, 21.1)), name).toBe('easy');
  });
  it("knows the easy run's own pace and effort", () => {
    for (const name of ['21 ק״מ בקצב קל', 'ריצה קלה 21 ק״מ קצב חופשי', '21 ק״מ ריצה קלה קצב 5:00', 'ריצה קלה קצב 5:00-5:20', 'ריצה קלה בקצב של 5:30', '21 ק״מ קל ב-5:15',
      '1:50 שעות קל', '20-22 ק״מ קל', 'ריצה קלה נוספת']) expect(planKindOf(w(name, 21)), name).toBe('easy');
    // The week's own easy pace is the line, when there is one.
    expect(planKindOf(w('21 ק״מ קל ב-4:50', 21), { easyBand: { min: 290, max: 330 } })).toBe('easy');
    expect(planKindOf(w('21 ק״מ קל ב-4:50', 21))).toBe('long');
  });
});
