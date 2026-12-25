import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

// A coach moves one runner's Wednesday session to Monday. It keeps its Wednesday key, and a send that clears Monday
// may take it off only when Wednesday is sent too (lib/watch/session-day).
const garmin = vi.hoisted(() => ({ account: new Map<string, { name: string; date?: string }>(), next: 100 }));
const clock = vi.hoisted(() => ({ today: '2026-10-11' }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    async createWorkout(w: { name: string }) { const id = `w${garmin.next++}`; garmin.account.set(id, { name: w.name }); return id; }
    async scheduleWorkout(id: string, date: string) { garmin.account.get(id)!.date = date; }
    async deleteWorkout(id: string) { garmin.account.delete(id); }
    async workoutExists(id: string) { return garmin.account.has(id); }
    async verifyWorkoutOnAccount(id: string) { if (!garmin.account.has(id)) throw new Error('not on account'); }
  },
}));
vi.mock('@/lib/garmin/converter', async (orig) => ({ ...(await orig<object>()), convertToGarminWorkout: (w: { name: string }) => ({ name: w.name }) }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: async () => {} }));
vi.mock('@/lib/plans/scope-server', async (orig) => ({ ...(await orig<object>()), youthPlanReader: async () => false }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn() }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => true }));
vi.mock('@/lib/utils', async (orig) => ({ ...(await orig<object>()), israelToday: () => clock.today }));

import { pushWeekToAthlete } from '@/lib/garmin/push-week';
import { appleProvider, enqueueAppleWeek } from '@/lib/watch/providers/apple';
import { resendOwnDay } from '@/lib/watch/resend-day';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { notifyAthlete } from '@/lib/push';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';

const WEEK = '2026-10-11';
const DAY = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const step = { order: 1, type: 'active', durationType: 'time', durationValue: 1200, targetType: 'open' };
type W = ParsedWorkout & { originalKey?: string };
const w = (dayOfWeek: number, name = DAY[dayOfWeek], steps: unknown[] = [step]) => ({ dayOfWeek, name, steps }) as unknown as W;
const week = (list: W[]) => normalizeWorkoutParts({ workouts: list }).workouts as W[];
const CLUB = () => week([w(0), w(1), w(2), w(3), w(4)]);
/** The runner's own week: Wednesday's session on Monday (lib/plans/push-selection keeps its key). */
const moved = (list: W[]) => list.map((x) => (x.dayOfWeek === 3 ? { ...x, originalKey: x.workoutKey, dayOfWeek: 1 } : x));
const only = (list: W[], ...days: number[]) => list.filter((x) => days.includes(x.dayOfWeek));
const again = (list: W[]) => list.map((x) => ({ ...x, name: `${x.name} חדש` }));

function database() {
  const d = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'garmin_auth', 'is_academy', 'group_id', 'approved', 'status', 'role', 'email', 'extra_roles', 'is_super_user', 'max_hr_bpm', 'birth_date'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'status', 'parsed_workouts', 'plan_text', 'raw_text', 'created_at', 'source', 'updated_at'],
      workout_deliveries: ['id', 'plan_id', 'athlete_id', 'workout_date', 'workout_data', 'garmin_workout_id', 'status', 'error_message', 'created_at', 'workout_key', 'provider', 'provider_plan_id', 'superseded_at'],
      app_settings: ['key', 'value'],
      activities: ['id', 'athlete_id', 'start_time', 'garmin_workout_id'],
    },
  });
  d.tables.athletes.push({ id: 'a1', name: 'R', garmin_auth: {}, is_academy: false, group_id: 'g1', approved: true, status: 'active', role: 'runner' });
  d.tables.groups.push({ id: 'g1', coach_id: COACH_ID, pace_profile: { marathonGoal: '3:00' } });
  d.tables.weekly_plans.push({ id: 'p1', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', parsed_workouts: { workouts: CLUB() } });
  return d;
}
let db: ReturnType<typeof database>;
const send = async (plannedWorkouts: W[]) => {
  const r = await pushWeekToAthlete({
    supabase: db.client, athlete: { id: 'a1', name: 'R', garmin_auth: {} }, plannedWorkouts, weekStartDate: WEEK, planId: 'p1', paceTarget: false, notify: false, cleanDayOnce: true,
  });
  expect(r.status).toBe('success');
};
/** What Garmin has, by day; the rows must say the same. */
const watch = () => {
  const of = (x: { name: string; date?: string }) => `${Number(x.date!.slice(8)) - 11} ${x.name}`;
  const has = [...garmin.account.values()].map(of).sort();
  const rows = db.tables.workout_deliveries.filter((r) => r.garmin_workout_id && r.status === 'success').map((r) => of({ name: r.workout_data.name, date: r.workout_date })).sort();
  expect(rows).toEqual(has);
  return has;
};

beforeEach(() => { garmin.account.clear(); garmin.next = 100; clock.today = WEEK; db = database(); });

describe('a session moved to another day for one runner: Garmin', () => {
  beforeEach(async () => {
    await send(moved(CLUB()));
    expect(watch()).toEqual(['0 ראשון', '1 רביעי', '1 שני', '2 שלישי', '4 חמישי']);
  });

  it('the day it was moved to is sent alone: it stays beside the new one', async () => {
    await send(again(only(CLUB(), 1)));
    expect(watch()).toEqual(['0 ראשון', '1 רביעי', '1 שני חדש', '2 שלישי', '4 חמישי']);
  });

  it('its own day is sent alone, without the custom week: it is back there, once, and the other day keeps its own', async () => {
    await send(again(only(CLUB(), 3)));
    expect(watch()).toEqual(['0 ראשון', '1 שני', '2 שלישי', '3 רביעי חדש', '4 חמישי']);
  });

  it('its own day is sent alone, with the custom week: the new one is on the day it was moved to, beside that day\'s own', async () => {
    await send(again(moved(only(CLUB(), 3))));
    expect(watch()).toEqual(['0 ראשון', '1 רביעי חדש', '1 שני', '2 שלישי', '4 חמישי']);
  });

  it('the whole week: as it is sent, with the custom week or without it', async () => {
    await send(moved(CLUB()));
    expect(watch()).toEqual(['0 ראשון', '1 רביעי', '1 שני', '2 שלישי', '4 חמישי']);
    await send(CLUB());
    expect(watch()).toEqual(['0 ראשון', '1 שני', '2 שלישי', '3 רביעי', '4 חמישי']);
  });

  it('another pack, whose Monday and Thursday differ: it stays', async () => {
    await send(again(only(CLUB(), 1, 4)));
    expect(watch()).toEqual(['0 ראשון', '1 רביעי', '1 שני חדש', '2 שלישי', '4 חמישי חדש']);
  });

  it('the runner sends that day to their own watch again: it stays', async () => {
    expect(await resendOwnDay('a1', '2026-10-12', db.client)).toMatchObject({ status: 'ok' });
    expect(watch()).toEqual(['0 ראשון', '1 רביעי', '1 שני', '2 שלישי', '4 חמישי']);
  });

  it('its own day became rest and both are sent: it goes', async () => {
    await send([...only(CLUB(), 1), ...week([w(3, 'מנוחה', [])])]);
    expect(watch()).toEqual(['0 ראשון', '1 שני', '2 שלישי', '4 חמישי']);
  });
});

it('its own day has passed: what is ahead is sent, and it stays where it is', async () => {
  const later = (list: W[]) => list.map((x) => (x.dayOfWeek === 1 ? { ...x, originalKey: x.workoutKey, dayOfWeek: 4 } : x));
  await send(later(CLUB()));
  clock.today = '2026-10-14';
  await send(again(only(CLUB(), 0, 1, 2, 3, 4)));
  expect(watch()).toEqual(['0 ראשון', '2 שלישי', '3 רביעי חדש', '4 חמישי חדש', '4 שני']);
});

it('its own day is one the runner\'s coach wrote for them, so the club\'s is not sent there: it stays', async () => {
  await send(moved(CLUB()));
  db.tables.weekly_plans.push({ id: 'own', coach_id: COACH_ID, athlete_id: 'a1', week_start_date: WEEK, status: 'pushed', parsed_workouts: { workouts: week([w(3, 'אישי')]) } });
  garmin.account.set('own-w', { name: 'אישי', date: '2026-10-14' });
  db.tables.workout_deliveries.push({ id: 'own-r', plan_id: 'own', athlete_id: 'a1', workout_date: '2026-10-14', workout_key: 'day-3-part-1-single', garmin_workout_id: 'own-w', status: 'success', workout_data: { name: 'אישי' } });
  await send(again(only(CLUB(), 1, 3)));
  expect(watch()).toEqual(['0 ראשון', '1 רביעי', '1 שני חדש', '2 שלישי', '3 אישי', '4 חמישי']);
});

describe('nothing was moved: a day is cleared as always', () => {
  it('two sessions became one, a day became rest, and a row without a key', async () => {
    await send(week([w(1), w(1, 'שני ערב'), w(2), w(4)]));
    db.tables.workout_deliveries.find((r) => r.workout_date === '2026-10-15')!.workout_key = null;
    await send(week([w(1, 'שני חדש'), w(2, 'מנוחה', []), w(4, 'חמישי חדש')]));
    expect(watch()).toEqual(['1 שני חדש', '4 חמישי חדש']);
  });
});

describe('a session moved to another day for one runner: Apple Watch', () => {
  const queue = (plannedWorkouts: W[]) => enqueueAppleWeek({ supabase: db.client, athlete: { id: 'a1', name: 'R', garmin_auth: null, max_hr_bpm: 180 }, plannedWorkouts, weekStartDate: WEEK, planId: 'p1', paceTarget: false });
  const live = () => db.tables.workout_deliveries.filter((r) => !r.superseded_at).map((r) => `${Number(String(r.workout_date).slice(8)) - 11} ${r.workout_data.name}`).sort();
  beforeEach(async () => { await queue(moved(CLUB())); });

  it('the day it was moved to is sent alone: it stays', async () => {
    await queue(again(only(CLUB(), 1)));
    expect(live()).toEqual(['0 ראשון', '1 רביעי', '1 שני חדש', '2 שלישי', '4 חמישי']);
  });
  it('its own day is sent alone, with the custom week: that day\'s own stays', async () => {
    await queue(again(moved(only(CLUB(), 3))));
    expect(live()).toEqual(['0 ראשון', '1 רביעי חדש', '1 שני', '2 שלישי', '4 חמישי']);
  });
  it('its own day is sent alone, without the custom week: the other day keeps its own', async () => {
    await queue(again(only(CLUB(), 3)));
    expect(live()).toEqual(expect.arrayContaining(['1 שני', '3 רביעי חדש']));
  });
  it('the whole week: every session on its own day, once', async () => {
    await queue(CLUB());
    expect(live()).toEqual(['0 ראשון', '1 שני', '2 שלישי', '3 רביעי', '4 חמישי']);
  });
});

// Monday's session was moved to Wednesday, and it is Tuesday at noon. Where the runner is isn't known, so Monday may still be
// sent (lib/watch/local-day). A send without the custom week must not take the session off Wednesday for a day that is over.
describe('a session moved to a later day, sent again without the custom week when its own day is over', () => {
  const TWO = () => week([w(0), w(1), w(1, 'שני ערב'), w(2), w(3), w(4)]);
  /** The first of Monday's sessions, on Wednesday. */
  const later = (list: W[]) => { const first = list.find((x) => x.dayOfWeek === 1); return list.map((x) => (x === first ? { ...x, originalKey: x.workoutKey, dayOfWeek: 3 } : x)); };
  const at = (day: string, time = '09:00') => { clock.today = day; vi.setSystemTime(new Date(`${day}T${time}:00Z`)); };
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); at(WEEK); });
  afterEach(() => { vi.useRealTimers(); });

  describe('Garmin', () => {
    it('it stays on the later day, and the rest of the week is sent', async () => {
      await send(later(CLUB()));
      at('2026-10-13');
      await send(again(CLUB()));
      expect(watch()).toEqual(['0 ראשון', '2 שלישי חדש', '3 רביעי חדש', '3 שני', '4 חמישי חדש']);
    });
    it('also when its own day has another session, which is sent', async () => {
      await send(later(TWO()));
      at('2026-10-13');
      await send(again(TWO()));
      expect(watch()).toEqual(['0 ראשון', '1 שני ערב חדש', '2 שלישי חדש', '3 רביעי חדש', '3 שני', '4 חמישי חדש']);
    });
    it('that day alone: nothing is sent, and nothing changes', async () => {
      await send(later(CLUB()));
      const [before, account] = [JSON.stringify(db.tables), JSON.stringify([...garmin.account])];
      at('2026-10-13');
      await send(again(only(CLUB(), 1)));
      expect([JSON.stringify(db.tables), JSON.stringify([...garmin.account])]).toEqual([before, account]);
    });
    it('a send that broke halfway left it off the watch: the next one sends it', async () => {
      await send(later(CLUB()));
      const row = db.tables.workout_deliveries.find((r) => r.workout_data.name === 'שני')!;
      garmin.account.delete(row.garmin_workout_id);
      row.status = 'failed';
      at('2026-10-13');
      await send(again(CLUB()));
      expect(watch()).toEqual(['0 ראשון', '1 שני חדש', '2 שלישי חדש', '3 רביעי חדש', '4 חמישי חדש']);
    });
    it('while its own day is still on, it goes back there', async () => {
      await send(later(CLUB()));
      at('2026-10-12');
      await send(CLUB());
      expect(watch()).toEqual(['0 ראשון', '1 שני', '2 שלישי', '3 רביעי', '4 חמישי']);
    });
    it('a session the custom week puts on that day is sent there, also when it is on a later one', async () => {
      await send(CLUB());
      at('2026-10-13');
      await send(again(moved(CLUB())));
      expect(watch()).toEqual(['0 ראשון', '1 רביעי חדש', '1 שני חדש', '2 שלישי חדש', '4 חמישי חדש']);
    });
  });

  describe('Apple Watch', () => {
    const input = (plannedWorkouts: W[]) => ({ supabase: db.client, athlete: { id: 'a1', name: 'R', garmin_auth: null, max_hr_bpm: 180 }, plannedWorkouts, weekStartDate: WEEK, planId: 'p1', paceTarget: false });
    const queue = (list: W[]) => enqueueAppleWeek(input(list));
    const live = () => db.tables.workout_deliveries.filter((r) => !r.superseded_at).map((r) => `${Number(String(r.workout_date).slice(8)) - 11} ${r.workout_data.name}`).sort();
    // On two days is as wrong as on none.
    it('it stays on the later day only, and the rest of the week is sent', async () => {
      await queue(later(CLUB()));
      at('2026-10-13');
      await queue(again(only(CLUB(), 1, 2, 3, 4)));
      expect(live()).toEqual(['0 ראשון', '2 שלישי חדש', '3 רביעי חדש', '3 שני', '4 חמישי חדש']);
    });
    it('also when its own day has another session, which is sent', async () => {
      await queue(later(TWO()));
      at('2026-10-13');
      await queue(again(only(TWO(), 1, 2, 3, 4)));
      expect(live()).toEqual(['0 ראשון', '1 שני ערב חדש', '2 שלישי חדש', '3 רביעי חדש', '3 שני', '4 חמישי חדש']);
    });
    it('that day alone: nothing is queued, nothing changes, and it is not called a delivery', async () => {
      await queue(later(CLUB()));
      const before = JSON.stringify(db.tables);
      at('2026-10-13');
      expect(await queue(again(only(CLUB(), 1)))).toMatchObject({ inserted: 0, kept: 0, superseded: 0 });
      expect(JSON.stringify(db.tables)).toBe(before);
      vi.mocked(notifyAthlete).mockClear();
      expect(await appleProvider.deliverWeek({ ...input(again(only(CLUB(), 1))), lockHeld: true })).toMatchObject({ status: 'success', nothingSent: true, behind: true });
      expect(JSON.stringify(db.tables)).toBe(before);
      expect(notifyAthlete).not.toHaveBeenCalled();
    });
    it('a session the custom week puts on that day is queued there', async () => {
      await queue(CLUB());
      at('2026-10-13');
      await queue(again(moved(only(CLUB(), 1, 2, 3, 4))));
      expect(live()).toEqual(expect.arrayContaining(['1 רביעי חדש', '1 שני חדש']));
    });
  });
});
