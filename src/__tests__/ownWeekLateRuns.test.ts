import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { matchAthleteActivities, resetProviderPlanProbe } from '@/lib/plans/match-athlete-activities';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';

/**
 * R9-01: the coach writes a trainee's own week after its first run was tied to the club's workout. That run held its
 * one place (UNIQUE activity_id), so the insert of the whole week was refused, at every sync, and nobody was told.
 */
const ATHLETE = 'a-1', CLUB = 'p-club', OWN = 'p-own';
const SCHEMA = {
  athletes: ['id', 'group_id'],
  groups: ['id', 'name'],
  weekly_plans: ['id', 'week_start_date', 'athlete_id', 'parsed_workouts', 'created_at', 'status'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'activity_name', 'garmin_workout_id', 'provider_plan_id', 'created_at'],
  workout_deliveries: ['id', 'plan_id', 'athlete_id', 'garmin_workout_id', 'workout_key', 'device_confirmed_at', 'provider', 'provider_plan_id', 'created_at'],
  activity_plan_matches: ['id', 'activity_id', 'athlete_id', 'weekly_plan_id', 'workout_key', 'group_number', 'match_method', 'score', 'evidence', 'ran_lane', 'created_at'],
};
const UNIQUE = { activity_plan_matches: [['activity_id'], ['athlete_id', 'weekly_plan_id', 'workout_key']] };
const step = (m: number) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: m, targetType: 'no_target' });
const week = (name: string) => normalizeParsedWorkouts({
  workouts: [10, 8, 12].map((k, day) => ({ dayOfWeek: day, name: `${name}${day}`, expectedDistanceM: k * 1000, steps: [step(k * 1000)] })),
}) as any;
const run = (id: string, day: string, km: number) => ({
  id, athlete_id: ATHLETE, start_time: `${day}T06:00:00Z`, distance: km * 1000, activity_name: 'Run', garmin_workout_id: null, provider_plan_id: null,
});
let db: ReturnType<typeof createMemoryDb>;
const ties = () => db.tables.activity_plan_matches;
const pairs = () => ties().map((r: any) => [r.activity_id, r.weekly_plan_id]).sort();
const sync = () => matchAthleteActivities(db.client, ATHLETE);

/** Sunday's run is tied to the club's week by a first sync; then the own week is written, and two more runs come in. */
async function lateOwnWeek() {
  await sync();
  expect(pairs()).toEqual([['sun', CLUB]]);
  db.tables.weekly_plans.push({ id: OWN, week_start_date: '2026-09-27', athlete_id: ATHLETE, parsed_workouts: week('own'), created_at: '2026-09-28T12:00:00Z', status: 'pushed' });
  db.tables.athlete_activities.push(run('mon', '2026-09-28', 8), run('tue', '2026-09-29', 12));
}

beforeEach(() => {
  resetProviderPlanProbe();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-30T10:00:00Z') });
  db = createMemoryDb({ schema: SCHEMA, unique: UNIQUE });
  db.tables.groups.push({ id: 'g-2', name: 'דבוקה 2' });
  db.tables.athletes.push({ id: ATHLETE, group_id: 'g-2' });
  db.tables.weekly_plans.push({ id: CLUB, week_start_date: '2026-09-27', athlete_id: null, parsed_workouts: week('club'), created_at: '2026-09-26T00:00:00Z', status: 'pushed' });
  db.tables.athlete_activities.push(run('sun', '2026-09-27', 10));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('an own week written after its first run', () => {
  it('the later runs are saved against it, and the first keeps the tie its runner saw, as it was', async () => {
    await lateOwnWeek();
    const first = JSON.stringify(ties()[0]);
    expect(await sync()).toEqual({ matched: 2, plans: 1 });
    expect(pairs()).toEqual([['mon', OWN], ['sun', CLUB], ['tue', OWN]]);
    expect(JSON.stringify(ties().find((r: any) => r.activity_id === 'sun'))).toBe(first);
  });

  it('the next sync changes nothing', async () => {
    await lateOwnWeek();
    await sync();
    const before = pairs();
    await sync();
    expect(pairs()).toEqual(before);
  });

  it("a coach's own tie to the club's workout stays theirs", async () => {
    await lateOwnWeek();
    ties()[0].match_method = 'manual';
    await sync();
    expect(pairs()).toEqual([['mon', OWN], ['sun', CLUB], ['tue', OWN]]);
    expect(ties().find((r: any) => r.activity_id === 'sun')).toMatchObject({ match_method: 'manual' });
  });

  it('is still saved in the 7 days after the week, for a watch that syncs late', async () => {
    await lateOwnWeek();
    vi.setSystemTime(new Date('2026-10-10T10:00:00Z'));
    await sync();
    expect(pairs()).toEqual([['mon', OWN], ['sun', CLUB], ['tue', OWN]]);
  });

  it('an older week stays exactly as it is', async () => {
    await lateOwnWeek();
    vi.setSystemTime(new Date('2026-10-11T10:00:00Z'));
    const before = JSON.stringify(ties());
    await sync();
    expect(JSON.stringify(ties())).toBe(before);
  });
});

it('the existing ties can not be read: an error, and nothing was deleted', async () => {
  await sync();
  const before = JSON.stringify(ties());
  const from = db.client.from.bind(db.client);
  db.client.from = (t: string) => {
    const q = from(t);
    if (t === 'activity_plan_matches') { const select = q.select.bind(q); q.select = (c: string) => { const r = select(c); if (c === 'activity_id, weekly_plan_id') r.then = (ok: any) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok); return r; }; }
    return q;
  };
  await expect(sync()).rejects.toBeTruthy();
  expect(JSON.stringify(ties())).toBe(before);
});

it('a run tied elsewhere while the sync ran costs that run only', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  db.tables.athlete_activities.push(run('mon', '2026-09-28', 8), run('tue', '2026-09-29', 12));
  const from = db.client.from.bind(db.client);
  let done = false;
  db.client.from = (t: string) => {
    const q = from(t);
    if (t === 'activity_plan_matches') {
      const insert = q.insert.bind(q);
      q.insert = (rows: any) => {
        if (!done) { done = true; ties().push({ id: 'm-x', activity_id: rows[0].activity_id, athlete_id: ATHLETE, weekly_plan_id: 'p-x', workout_key: 'k', match_method: 'manual' }); }
        return insert(rows);
      };
    }
    return q;
  };
  expect((await sync()).matched).toBe(2);
  expect(ties()).toHaveLength(3);
  expect(ties().filter((r: any) => r.weekly_plan_id === CLUB)).toHaveLength(2);
  expect(warn).toHaveBeenCalledTimes(1);
});
