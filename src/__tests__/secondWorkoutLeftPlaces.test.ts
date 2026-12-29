import { beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb } from './helpers/memory-db';

/**
 * The places that did not know a second workout: the coach's alert, the weekend message, missed in a row, a shared
 * workout, the pack's week. In each: what it says from the start day on, and that without one nothing changed.
 */
let from: string | null = null, club: string | null = null;
vi.mock('@/lib/plans/second-workout-from', () => ({ get SECOND_WORKOUT_FROM() { return from; }, SECOND_WORKOUT_SHOWN_FROM: null }));
vi.mock('@/lib/plans/second-workout-club-from', () => ({ get SECOND_WORKOUT_CLUB_FROM() { return club; } }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/coach/quiet', () => ({ computeQuiet: async () => ({ today: '', days: 3, availabilityAvailable: true, quiet: [] }) }));
vi.mock('@/lib/academy/trainee-coaches', async (orig) => ({ ...(await orig<object>()), traineeIdsOfCoach: async () => [] }));
vi.mock('@/lib/push', () => ({ notifyAthletes: vi.fn(), notifyAthlete: vi.fn() }));
const { computeCoachAlerts } = await import('@/lib/coach/alerts');
const { coachWeek } = await import('@/lib/academy/week-moments-server');
const { loadMissedStreaks } = await import('@/lib/academy/missed-streak-server');
const { loadSummaries } = await import('@/lib/workout-shares/server');
const { packWeekReader } = await import('@/lib/academy/pack-week');

const RUNNER = 'aaaaaaaa-0000-4000-8000-000000000001';
const WEEK = '2026-12-27', TUE = '2026-12-29', WED = '2026-12-30', THU = '2026-12-31';
const km = (dayOfWeek: number, name: string, n: number, more: object = {}) => ({
  dayOfWeek, name, description: '', distanceMinKm: n, distanceMaxKm: n,
  steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: n * 1000, targetType: 'no_target' }], ...more,
});
const plan = (workouts: object[], athlete: string | null = RUNNER) => db.tables.weekly_plans.push({
  id: 'p1', coach_id: COACH_ID, athlete_id: athlete, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts: normalizeParsedWorkouts({ workouts } as never),
});
const key = (i: number) => db.tables.weekly_plans[0].parsed_workouts.workouts[i].workoutKey as string;
/** A run of workout `i` of the plan. */
const ran = (date: string, i: number, metres: number) => {
  const id = `r${db.tables.athlete_activities.length}`;
  db.tables.athlete_activities.push({ id, athlete_id: RUNNER, start_time: `${date}T05:00:00Z`, distance: metres, duration: metres * 0.3, moving_duration: metres * 0.3, average_pace: 300, activity_type: 'running', source: 'garmin' });
  db.tables.activity_plan_matches.push({ id: `m${id}`, activity_id: id, athlete_id: RUNNER, weekly_plan_id: 'p1', workout_key: key(i), group_number: 1, match_method: 'auto', score: 90 });
};
const sent = (date: string, ...keys: Array<string | null>) => keys.forEach((k) => db.tables.workout_deliveries.push({ id: `d${db.tables.workout_deliveries.length}`, athlete_id: RUNNER, workout_date: date, status: 'success', workout_key: k }));

beforeEach(() => {
  from = WEEK;
  club = null;
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.groups.push({ id: 'g1', name: 'קבוצה 1', coach_id: COACH_ID });
  db.tables.athletes.push({ id: RUNNER, coach_id: COACH_ID, name: 'R', group_id: 'g1', status: 'active', approved: true, is_academy: true, role: 'athlete', availability: 'active', garmin_auth: 'enc:x', has_garmin: true, garmin_last_sync_at: `${THU}T06:00:00Z` });
});

describe('the coach\'s alert "not on the watch"', () => {
  const alerts = async () => (await computeCoachAlerts(db.client as never, { scope: null, healthIds: null, health: 'none', noRunDays: 3, now: new Date(`${WED}T10:00:00Z`) })).runners.flatMap((r) => r.alerts);
  const missing = (workout: string, date = WED) => [{ kind: 'notOnWatch', date, workout }];
  /** Wednesday morning and evening, Thursday one. */
  const two = (evening: object = {}) => plan([km(3, 'morning', 10), km(3, 'evening', 6, evening), km(4, 'thursday', 8)]);

  it('one of two was sent: the other is named; before the start day the day is all sent', async () => {
    two();
    sent(WED, key(0));
    expect(await alerts()).toEqual(missing('evening'));
    from = null;
    expect(await alerts()).toEqual([]);
  });
  it('the morning was run and the evening is not on the watch: today, not tomorrow', async () => {
    two();
    ran(WED, 0, 10000);
    sent(WED, key(0));
    expect(await alerts()).toEqual(missing('evening'));
    from = null;
    expect(await alerts()).toEqual(missing('thursday', THU));
  });
  it('both sent, also under an older key or as a whole day: no alert', async () => {
    two();
    sent(WED, key(0), key(1));
    expect(await alerts()).toEqual([]);
    db.tables.workout_deliveries.length = 0;
    sent(WED, 'day-3-part-0-single', key(1));
    expect(await alerts()).toEqual([]);
    db.tables.workout_deliveries.length = 0;
    sent(WED, null);
    expect(await alerts()).toEqual([]);
  });
  it('sent under an older key and one was added since: still one missing', async () => {
    two();
    ran(WED, 0, 10000);
    sent(WED, 'day-3-part-0-single');
    expect(await alerts()).toEqual(missing('evening'));
  });
  it('a run that may have been both, an optional one, one with nothing to send: no false alert', async () => {
    two();
    ran(WED, 0, 16000);
    sent(WED, key(0));
    sent(THU, key(2));
    expect(await alerts()).toEqual([]);
    // The morning went under an older key, and the optional evening went nowhere.
    db.tables.weekly_plans.length = db.tables.athlete_activities.length = db.tables.activity_plan_matches.length = db.tables.workout_deliveries.length = 0;
    two({ optional: true });
    sent(WED, 'day-3-part-0-single');
    expect(await alerts()).toEqual([]);
    db.tables.workout_deliveries.length = 0;
    sent(WED, key(0));
    for (const evening of [{ optional: true }, { steps: [] }]) {
      db.tables.weekly_plans.length = db.tables.athlete_activities.length = db.tables.activity_plan_matches.length = 0;
      two(evening);
      expect(await alerts(), JSON.stringify(evening)).toEqual([]);
    }
  });
});

describe('the weekend message', () => {
  const tuesday = async () => {
    const { moments } = await coachWeek(db.client as never, 'coach', WEEK, '2026-12-26T10:00:00Z');
    return [moments.find((m) => m.kind === 'prep_tue')!.body, moments.find((m) => m.kind === 'plan')!.goals[0].text];
  };
  it('from the club\'s start date it names both workouts and counts both; before it, one', async () => {
    plan([km(2, 'morning', 10, { workoutName: '6 × 1000' }), km(2, 'evening', 6, { workoutName: 'קלה', partKind: 'evening' })], null);
    expect(await tuesday()).toEqual(['מחר 6 × 1000. ', '1 מתוך 1 אימונים']); // only a trainee's own week has a date
    club = WEEK;
    expect(await tuesday()).toEqual(['מחר 6 × 1000 + קלה. ', '2 מתוך 2 אימונים']);
    from = null;
    expect(await tuesday()).toEqual(['מחר 6 × 1000. ', '1 מתוך 1 אימונים']);
  });
  it('one practice saved in parts keeps its one name', async () => {
    plan([km(2, 'warm', 2, { partKind: 'warmup' }), km(2, 'reps', 8, { partKind: 'main', workoutName: '6 × 1000' })], null);
    expect((await tuesday())[0]).toBe('מחר 6 × 1000. ');
  });
});

describe('missed in a row', () => {
  const people = async () => (await loadMissedStreaks(db.client as never, [RUNNER], THU, 3)).people.map((p) => [p.count, p.first, p.last]);
  it.each([['told apart', WEEK], ['not set', null]])('%s: two missed on a day are one day, and a day with one of them run is not missed', async (_n, start) => {
    from = start;
    plan([km(1, 'monday', 5), km(2, 'morning', 10), km(2, 'evening', 6)]);
    expect(await people()).toEqual([[2, '2026-12-28', TUE]]);
    ran(TUE, 2, 6000);
    expect(await people()).toEqual([]);
  });
});

describe('a shared workout and the pack\'s week', () => {
  it('a share of the day names both and gives no km of one', async () => {
    club = WEEK;
    plan([km(2, 'morning', 10), km(2, 'evening', 6, { partKind: 'evening' })], null);
    const share = { id: 's1', from_athlete: RUNNER, plan_week_start: WEEK, plan_day: 2, activity_id: null };
    const title = async () => (await loadSummaries(db.client as never, [share as never])).get('s1');
    const both = await title();
    from = null;
    const one = await title();
    expect([both?.title, one?.title]).toEqual(['morning + evening', 'morning']);
    expect(JSON.stringify(both)).not.toContain('10');
  });
  it('the pack\'s week holds both workouts, with or without a start day', () => {
    const club = normalizeParsedWorkouts({ workouts: [km(2, 'morning', 10), km(2, 'evening', 6)] } as never);
    const read = () => packWeekReader({ versionOf: () => 1, refs: null } as never)(club, 'g1', WEEK);
    const on = read();
    from = null;
    expect(on.workouts.map((w) => w.name)).toEqual(['morning', 'evening']);
    expect(read()).toEqual(on);
  });
});
