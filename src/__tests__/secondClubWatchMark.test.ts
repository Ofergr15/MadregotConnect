import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import type { ParsedWorkout } from '@/lib/ai/types';
import { COACH_ID } from '@/lib/constants';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { packCopies, packWeekForWatch } from '@/lib/plans/pack-copies';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Whether each of two workouts of the CLUB's day is on the watch: on the coach's week board, the trainee's home and in the
 * morning reminder. The first block holds what the three say while the start dates are not set, by hashes that this very
 * file made on a367e54e7, before the second one had a mark. Synthetic data only.
 */
vi.setConfig({ testTimeout: 60_000 });
const start = vi.hoisted(() => ({ own: null as string | null, shown: null as string | null, club: null as string | null }));
vi.mock('@/lib/plans/second-workout-from', () => ({ get SECOND_WORKOUT_FROM() { return start.own; }, get SECOND_WORKOUT_SHOWN_FROM() { return start.shown; } }));
vi.mock('@/lib/plans/second-workout-club-from', () => ({ get SECOND_WORKOUT_CLUB_FROM() { return start.club; } }));

let ids = 0;
const uid = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
const RUNNER = uid(), GROUP = uid(), CLUB = uid(), OWN = uid();
const staff = { athleteId: uid(), isStaff: true, isSuperUser: true, email: '', role: 'admin', roles: ['admin'], viewingAsBy: null };
const verified = async () => ({ denied: null, caller: staff });
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: () => verified(), requireStaffCaller: () => verified(), requireCallerForAthlete: () => verified() }));
let sentDate = false;
vi.mock('@/lib/features/server', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: async (key: string) => sentDate && key === 'watch_sent_date' }));
vi.mock('@/lib/academy/sent-date', async (orig) => ({ ...(await orig<object>()), sentDateOn: async () => sentDate }));
vi.mock('@/lib/academy/me-reads', async (orig) => ({ ...(await orig<object>()), loadTraineeUnread: async () => 0 }));
const pushed: string[] = [];
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: { copy: (l: string) => { title: string; body: string } }) => { const c = o.copy('he'); pushed.push(`${c.title}\n${c.body}`); return { subscriptions: 1, delivered: 1 }; },
  subscriptionsForAthletes: async (who: string[]) => who.map((athlete_id) => ({ athlete_id })),
}));
vi.mock('@/lib/wellness/sweep', () => ({ fetchNight: async () => null }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const WEEK = '2026-12-27', TUE = '2026-12-29', THU = '2026-12-31', SIX_AM = `${TUE}T04:00:00Z`;
type Of = [partKind: string, km: number, more?: object];
const A: Of = ['morning', 10], B: Of = ['evening', 6];
const week = (tue: Of[], thu: Of[] = [['morning', 8], ['evening', 5]]) => normalizeParsedWorkouts({
  workouts: [[2, tue], [4, thu]].flatMap(([dayOfWeek, list]) => (list as Of[]).map(([partKind, km, more], i) => ({
    dayOfWeek, name: `${km}`, description: '', partKind, partIndex: i + 1, ...more,
    steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: km * 1000, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 330 }],
  }))),
}) as unknown as { workouts: ParsedWorkout[] };
const plan = (id: string, athlete_id: string | null, parsed_workouts: unknown) => db.tables.weekly_plans.push({
  id, coach_id: COACH_ID, athlete_id, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts });
/** What went to the watch: these workouts of the week as it was then, by place. */
const send = (then: { workouts: ParsedWorkout[] }, which: number[], more: object = {}) => {
  const copy = packWeekForWatch(packCopies(then)!, 'group1');
  which.forEach((i) => db.tables.workout_deliveries.push({
    id: uid(), athlete_id: RUNNER, plan_id: CLUB, workout_key: copy[i].workoutKey, workout_date: copy[i].dayOfWeek === 2 ? TUE : THU, status: 'success', provider: 'garmin',
    workout_data: convertToGarminWorkout(copy[i], {}, { paceTarget: true, note: true }), created_at: `2026-12-27T0${i}:00:00.000Z`, superseded_at: null, device_confirmed_at: null, ...more }));
};
/* eslint-disable @typescript-eslint/no-explicit-any */
const get = async (path: string, mod: Promise<{ GET: (r: Request) => Promise<Response> }>): Promise<any> => {
  const res = await (await mod).GET(new Request(`http://x/api/academy/${path}`, { headers: { authorization: 'Bearer x' } }));
  expect(res.status).toBe(200);
  return res.json();
};
const three = async () => {
  pushed.length = 0;
  const board = await get(`week-board?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/week-board/route'));
  const home = await get(`today?athleteId=${RUNNER}`, import('@/app/api/academy/today/route'));
  const sent = await (await import('@/lib/academy/morning-reminder-server')).dispatchMorningReminders(db.client as never, SIX_AM);
  return { board, home, reminder: { sent, pushed: [...pushed] } };
};

const NOW = week([A, B]);
const CASES: Record<string, () => void> = {
  both: () => { plan(CLUB, null, NOW); send(NOW, [0, 1, 2, 3]); },
  'only the first': () => { plan(CLUB, null, NOW); send(NOW, [0]); },
  'only the second': () => { plan(CLUB, null, NOW); send(NOW, [1]); },
  neither: () => { plan(CLUB, null, NOW); },
  'neither arrived': () => { plan(CLUB, null, NOW); send(NOW, [0, 1], { status: 'failed' }); },
  'the second was edited since': () => { plan(CLUB, null, NOW); send(week([A, ['evening', 7]]), [0, 1]); },
  'the first was edited since': () => { plan(CLUB, null, NOW); send(week([['morning', 11], B]), [0, 1]); },
  'the second was edited and sent again': () => { plan(CLUB, null, NOW); send(week([A, ['evening', 7]]), [0, 1]); send(NOW, [1], { created_at: '2026-12-28T10:00:00Z' }); },
  'the second was added after the send': () => { plan(CLUB, null, NOW); send(week([['single', 10]]), [0]); },
  'the one that was sent became the second': () => { plan(CLUB, null, NOW); send(week([['morning', 6], ['evening', 10]]), [0]); },
  'the two changed places': () => { plan(CLUB, null, NOW); send(week([['morning', 6], ['evening', 10]]), [0, 1]); },
  'two that are the same, only the first': () => { const same = week([A, ['evening', 10]]); plan(CLUB, null, same); send(same, [0]); },
  'the second in parts, only the second': () => {
    const parts = week([A, ['warmup', 2], ['main', 5], ['cooldown', 1]]); plan(CLUB, null, parts); send(parts, [1, 2, 3]); },
  'a one-day session': () => { plan(CLUB, null, NOW); send(NOW, [0], { plan_id: null, workout_key: `day:${TUE}` }); },
  'a week of their own, and what was left of the club\'s': () => { plan(CLUB, null, NOW); send(NOW, [0, 1]); plan(OWN, RUNNER, NOW); },
};

beforeAll(async () => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(SIX_AM) }); await import('@/app/api/academy/week-board/route'); }, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  ids = 100; sentDate = false;
  start.own = start.shown = start.club = null;
  db = createMemoryDb({ schema: SCHEMA, defaults: { scheduled_notifications: () => ({ id: uid() }) }, unique: { scheduled_notifications: [['id']] } });
  Object.assign(db.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } });
  db.tables.groups.push(...[[GROUP, 'A', 'SUB 2:30'], [uid(), 'B', 'SUB 2:35'], [uid(), 'C', 'SUB 2:45']].map(([id, name, marathonGoal]) => ({ id, name, coach_id: COACH_ID, pace_profile: { marathonGoal } })));
  db.tables.athletes.push({ id: RUNNER, coach_id: COACH_ID, name: 'R', role: 'runner', group_id: GROUP, status: 'active', approved: true, is_academy: true, garmin_auth: 'x',
    notification_prefs: { morningReminder: { enabled: true, time: '06:00' } } });
});

describe('no start date for the club\'s week: to the letter as before', () => {
  it.each([['none of the three', null, null], ['only a trainee\'s own week', WEEK, null], ['only shown', null, WEEK]])('%s', async (_n, own, shown) => {
    start.own = own; start.shown = shown;
    const seen: Record<string, string> = {};
    for (const [name, make] of Object.entries(CASES)) {
      for (const t of Object.values(db.tables)) if (t === db.tables.weekly_plans || t === db.tables.workout_deliveries || t === db.tables.scheduled_notifications) t.length = 0;
      ids = 200; sentDate = false; make();
      const plain = await three();
      db.tables.scheduled_notifications.length = 0; sentDate = true;
      seen[name] = createHash('sha256').update(JSON.stringify([plain, await three()])).digest('hex').slice(0, 16);
      expect(plain.reminder.pushed).toHaveLength(1);
    }
    expect(seen).toMatchSnapshot();
  });
});

describe('with it, each of the two by its own send', () => {
  beforeEach(() => { start.own = start.club = WEEK; });
  const onTuesday = async () => {
    const { board, home, reminder } = await three();
    const row = board.workouts.find((w: any) => w.date === TUE);
    return { board: [row, row.sameDay[0]], home: [home.card, home.card.sameDay[0]], said: reminder.pushed[0], thursday: board.workouts.find((w: any) => w.date === THU) };
  };
  const marks = (two: any[]) => two.map((w) => w.onWatch);
  it.each<[string, boolean, boolean]>([
    ['both', true, true], ['only the first', true, false], ['only the second', false, true], ['neither', false, false], ['neither arrived', false, false],
    ['the second was edited since', true, false], ['the first was edited since', false, true], ['the second was edited and sent again', true, true],
    ['the second was added after the send', true, false], ['the one that was sent became the second', false, true], ['the two changed places', true, true],
    ['two that are the same, only the first', true, false], ['the second in parts, only the second', false, true], ['a one-day session', true, false],
    ['a week of their own, and what was left of the club\'s', false, false],
  ])('%s', async (name, first, second) => {
    CASES[name]();
    const seen = await onTuesday();
    expect(marks(seen.board)).toEqual([first, second]);
    // The home puts a practice with a main part first, whatever its place.
    expect(marks(seen.home)).toEqual(name.includes('in parts') ? [second, first] : [first, second]);
    expect(seen.said).toMatch(first && second ? /⌚ נשלח לגרמין/ : first || second ? /⌚ חלק נשלח לגרמין/ : /עוד לא בשעון/);
  });

  it('Thursday speaks for itself', async () => {
    plan(CLUB, null, NOW); send(NOW, [0, 1, 3]);
    const { thursday } = await onTuesday();
    expect([thursday.onWatch, thursday.sameDay[0].onWatch]).toEqual([false, true]);
  });

  it('when each was sent is its own time, and is not said of one that is not there', async () => {
    sentDate = true;
    CASES['the second was edited and sent again']();
    for (const two of Object.values(await onTuesday()).slice(0, 2) as any[][]) expect(two.map((w) => w.sentAt)).toEqual(['2026-12-27T00:00:00.000Z', '2026-12-28T10:00:00.000Z']);
    db.tables.workout_deliveries.length = 0; db.tables.weekly_plans.length = 0; db.tables.scheduled_notifications.length = 0;
    CASES['only the second']();
    for (const two of Object.values(await onTuesday()).slice(0, 2) as any[][]) expect(two.map((w) => w.sentAt)).toEqual([undefined, '2026-12-27T01:00:00.000Z']);
  });

  it('from the start date only', async () => {
    start.club = THU;
    plan(CLUB, null, NOW); send(NOW, [0, 1, 2]);
    const { board, reminder } = await three();
    const [tue, thu] = [TUE, THU].map((d) => board.workouts.find((w: any) => w.date === d));
    expect([tue.sameDay, tue.onWatch, thu.onWatch, thu.sameDay[0].onWatch]).toEqual([undefined, true, true, false]);
    expect(reminder.pushed[0]).toMatch(/⌚ נשלח לגרמין/);
  });
});
