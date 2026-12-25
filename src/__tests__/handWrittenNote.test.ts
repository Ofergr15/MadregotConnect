// A week written by hand holds the club's other days: only the hand-written day's note goes to the watch. Synthetic people only.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, dateOf, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/garmin/persist-tokens', () => ({ persistRefreshedGarminTokens: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ paceAlerts: false }) }));
const { pushOwnWeek } = await import('@/lib/watch/own-week');

const own = 'Added by Madregot app';
let notes: Record<string, string>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); w.runner('a'); notes = {};
  const real = FakeGarminClient.prototype.createWorkout;
  vi.spyOn(FakeGarminClient.prototype, 'createWorkout').mockImplementation(function (this: FakeGarminClient, x: any) { notes[x.workoutName] = x.description; return real.call(this, x); });
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
const club = { ...({} as object), description: 'קבוצה 1: 3:20, קבוצה 3: 4:10' };
const week = (key: string, blob: object) => w.plan('a', [], '', { status: 'draft' }, { workouts: [{ ...w.workout(4, 'מועדון'), ...club }, { ...w.workout(5, 'מרוץ'), workoutKey: key, description: 'בהצלחה' }], manual: true, ...blob });

it.each([['named', 'x', { personalDays: [5] }], ['known by its key', `personal-${dateOf(5)}`, {}]])('a week by hand (%s): the hand-written day\'s note alone', async (_n, key, blob) => {
  w.plan(null, [], '', {}, { workouts: [{ ...w.workout(4, 'מועדון'), ...club }] });
  week(key, blob);
  expect(await pushOwnWeek('a', WEEK)).toMatchObject({ status: 'ok' });
  expect(notes).toEqual({ 'מועדון': own, 'מרוץ': 'בהצלחה' });
});
it('a trainee\'s own week: every note, as before', async () => {
  Object.assign(w.tables.athletes[0], { is_academy: true });
  w.plan('a', [], '', {}, { workouts: [{ ...w.workout(4, 'אישי'), description: 'לאט' }] });
  await pushOwnWeek('a', WEEK);
  expect(notes).toEqual({ 'אישי': 'לאט' });
});
