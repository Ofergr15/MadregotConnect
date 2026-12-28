import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { clearYouthCache } from '@/lib/youth/world';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * Row 40, against rows: who is on the list, who is told, and that nothing at all is sent while either switch is off.
 * Thursday 2026-12-24, 10:00 in Israel. Everybody's own plan asked for runs on Sunday, Tuesday and Wednesday.
 */
vi.setConfig({ testTimeout: 60_000 });
const NOW = new Date('2026-12-24T10:02:00+02:00');
const WEEK = '2026-12-20';
const [COACH, OTHER_COACH, MANAGER, LEFT, NOA, EYAL, GIL] = Array.from({ length: 7 }, uid);
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
let failTable: string | null = null;
let failOp: string | null = null; // null: every operation on it
let failRead: ((q: { table: string; columns?: string; filters: string[] }) => boolean) | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const pushes: Array<{ athleteId: string; url: string; title: string; body: string; category?: string }> = [];
type Result = { subscriptions: number; delivered: number | null; lost?: true; unsure?: true };
/** What the push answers for one coach; an Error is thrown. */
const answers = new Map<string, Result | Error>();
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: { athleteId: string; url: string; category?: string; copy: (l: 'he') => { title: string; body: string } }): Promise<Result> => {
    const answer = answers.get(o.athleteId);
    if (answer instanceof Error) throw answer;
    if (answer) return answer;
    pushes.push({ athleteId: o.athleteId, url: o.url, category: o.category, ...o.copy('he') });
    return { subscriptions: 1, delivered: 1 };
  },
}));

const run = (dayOfWeek: number, more: object = {}) => ({ dayOfWeek, name: 'ריצה קלה', description: '', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000 }], ...more });
const strength = (dayOfWeek: number) => ({ dayOfWeek, name: 'אימון כוח', description: '', steps: [] });
const plan = (athlete_id: string, workouts: object[], week = WEEK) => db.tables.weekly_plans.push({
  id: uid(), coach_id: COACH_ID, athlete_id, week_start_date: week, status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts: normalizeParsedWorkouts({ workouts } as never),
});
const ran = (athlete_id: string, day: string, activity_type = 'running') => db.tables.athlete_activities.push({
  id: uid(), athlete_id, start_time: `${day}T06:00:00Z`, distance: 5000, duration: 1800, moving_duration: 1800, average_pace: 360, activity_type, source: 'garmin',
});
const trainee = (id: string, name: string, coach: string | null, more: object = {}) => db.tables.athletes.push({
  id, name, coach_id: COACH_ID, is_academy: true, approved: true, status: 'active', role: 'runner', extra_roles: [], academy_coach_id: coach,
  has_garmin: true, garmin_auth: 'x', garmin_last_sync_at: '2026-12-24T06:12:00Z', ...more,
});
const staff = (id: string, role: string, more: object = {}) => db.tables.athletes.push({ id, name: role, coach_id: COACH_ID, is_academy: false, approved: true, status: 'active', role, extra_roles: [], ...more });
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const setting = (missedStreak: object) => { db.tables.academy_settings.length = 0; db.tables.academy_settings.push({ coach_id: COACH_ID, settings: { missedStreak } }); };
const flag = (enabled: boolean, scope_type = 'club', scope_id = '*') => db.tables.feature_enablements.push({ feature: 'academy_missed_streak', scope_type, scope_id, enabled });

const { loadMissedStreaks, runMissedStreakPush } = await import('@/lib/academy/missed-streak-server');
const { reportUnfinished, tickLedger } = await import('@/lib/cron/tick-ledger');
/** One run of the tick: the real ledger, a new one each time. */
const push = (now = NOW) => runMissedStreakPush(db.client as never, now, tickLedger(db.client as never, () => {}));
const LATER = new Date('2026-12-24T10:07:00+02:00');
const LAST = new Date('2026-12-24T10:12:00+02:00');
const written = () => db.tables.scheduled_notifications.map((r) => String(r.url)).sort();
const DAY_ROW = '#ledger:missed-streak-day:2026-12-24';
const streakRow = (coach: string, who: string) => `#ledger:missed-streak:${coach}:${who}:2026-12-20:2026-12-24`;
const list = async (ids = [NOA, EYAL, GIL]) => {
  const r = await loadMissedStreaks(db.client as never, ids, '2026-12-24', 3);
  return { people: r.people.map((p) => [p.name, p.count]), noData: r.noData.map((n) => [n.name, n.kind]) };
};

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
  clearYouthCache();
  failTable = null; failOp = null; failRead = null;
  answers.clear();
  pushes.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA, unique: { scheduled_notifications: [['id']] }, fail: (q) => (failRead?.(q) || (q.table === failTable && (!failOp || q.op === failOp)) ? { code: '57014', message: 'timeout' } : null) });
  staff(COACH, 'academy_coach'); staff(OTHER_COACH, 'academy_coach'); staff(MANAGER, 'academy_manager'); staff(LEFT, 'runner');
  trainee(NOA, 'Noa', COACH); trainee(EYAL, 'Eyal', OTHER_COACH); trainee(GIL, 'Gil', null);
  for (const id of [NOA, EYAL, GIL]) plan(id, [run(0), run(2), run(3)]);
});

describe('who is on the list', () => {
  it('three planned runs, none of them run', async () => {
    expect(await list()).toEqual({ people: [['Eyal', 3], ['Gil', 3], ['Noa', 3]], noData: [] });
  });

  it('a run closes it, a ride does not', async () => {
    ran(NOA, '2026-12-23'); ran(EYAL, '2026-12-23', 'cycling');
    expect((await list([NOA, EYAL])).people).toEqual([['Eyal', 3]]);
  });

  it('optional and strength are not counted, and a run behind them on the same day is', async () => {
    db.tables.weekly_plans.length = 0;
    plan(NOA, [strength(0), run(0), run(2, { optional: true }), run(2), strength(3)]);
    expect((await list([NOA])).people).toEqual([['Noa', 2]]);
  });

  it('nobody injured, on a break or under 21', async () => {
    Object.assign(row(NOA), { availability: 'injured' });
    Object.assign(row(EYAL), { availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'trip', from: '2026-12-22', until: '2026-12-28' }) });
    Object.assign(row(GIL), { is_youth: true });
    expect(await list()).toEqual({ people: [], noData: [] });
  });

  it('after a break the count begins again on the day of return', async () => {
    Object.assign(row(NOA), { availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'trip', from: '2026-12-18', until: '2026-12-21' }) });
    expect((await list([NOA])).people).toEqual([['Noa', 2]]);
  });

  it('a race this week or last week: not counted', async () => {
    db.tables.athlete_races.push({ id: uid(), athlete_id: NOA, name: 'R', race_date: '2026-12-18' });
    expect((await list([NOA])).people).toEqual([]);
  });

  it('data that stopped before the last missed day: apart, and in no count', async () => {
    Object.assign(row(NOA), { garmin_last_sync_at: '2026-12-19T08:00:00Z' });
    expect(await list([NOA])).toEqual({ people: [], noData: [['Noa', 'stopped']] });
  });

  it('a goal whose race the calendar could not be asked about: an error, never "missed"', async () => {
    db.tables.academy_goals.push({ athlete_id: NOA, goal_type: 'half', target_race: 'R', target_race_date: '2027-03-01', event_id: uid() });
    failTable = 'events';
    await expect(list([NOA])).rejects.toBeTruthy();
  });

  it.each(['athlete_activities', 'athlete_races', 'weekly_plans', 'academy_goals'])('%s not read: an error, never "missed"', async (table) => {
    failTable = table;
    await expect(list([NOA])).rejects.toBeTruthy();
  });
});

describe("the club's week is only of whoever trains by it", () => {
  const PACK = uid();
  const club = (week = WEEK) => db.tables.weekly_plans.push({
    id: uid(), coach_id: COACH_ID, athlete_id: null, week_start_date: week, status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts: normalizeParsedWorkouts({ workouts: [run(0), run(2), run(3)] } as never),
  });
  const history = (athlete_id: string, from_date: string, group_id: string | null) => db.tables.athlete_pack_history.push({ id: uid(), athlete_id, group_id, from_date, created_at: `${from_date}T08:00:00Z` });
  beforeEach(() => {
    db.tables.weekly_plans.length = 0;
    db.tables.groups.push({ id: PACK, name: 'דבוקה 2', coach_id: COACH_ID });
    club();
  });

  it('no pack and no week of their own: missed nothing, and nobody is told', async () => {
    expect(await list([NOA])).toEqual({ people: [], noData: [] });
    setting({ on: true, count: 3 }); flag(true);
    expect(await push()).toBe(0);
    expect(pushes).toEqual([]);
  });

  it('in a pack: they train by it, and it counts', async () => {
    row(NOA).group_id = PACK;
    expect(await list([NOA, EYAL])).toEqual({ people: [['Noa', 3]], noData: [] });
  });

  it('no pack and a week of their own: that one counts, beside a club week', async () => {
    plan(NOA, [run(0), run(2), run(3)]);
    expect((await list([NOA])).people).toEqual([['Noa', 3]]);
  });

  it('joined a pack this week: the weeks before it are not held against them', async () => {
    club('2026-12-13'); club('2026-12-06');
    row(NOA).group_id = PACK;
    history(NOA, '2026-11-01', null); history(NOA, '2026-12-20', PACK);
    expect((await list([NOA])).people).toEqual([['Noa', 3]]);
  });

  it('left the pack: its week is not theirs any more', async () => {
    history(NOA, '2026-11-01', PACK); history(NOA, '2026-12-23', null);
    expect(await list([NOA])).toEqual({ people: [], noData: [] });
  });

  it('whose week it is was not read: not known, in no count, and nobody is told; a week of their own still counts', async () => {
    row(NOA).group_id = PACK;
    plan(EYAL, [run(0), run(2), run(3)]);
    failRead = (q) => q.table === 'athletes' && q.columns === 'id, is_academy, group_id';
    expect(await list([NOA, EYAL])).toEqual({ people: [['Eyal', 3]], noData: [['Noa', 'unknown']] });
    setting({ on: true, count: 3 }); flag(true);
    expect(await push()).toBe(1);
    expect(pushes.map((p) => p.athleteId)).toEqual([OTHER_COACH]);
  });
});

describe('the message', () => {
  beforeEach(() => { setting({ on: true, count: 3 }); flag(true); });

  it("goes to each trainee's own academy coach, with a count and no name", async () => {
    expect(await push()).toBe(2);
    expect(pushes.map((p) => p.athleteId).sort()).toEqual([COACH, OTHER_COACH].sort());
    const mine = pushes.find((p) => p.athleteId === COACH)!;
    expect(mine).toMatchObject({ category: 'management', url: `/dashboard/academy/week?athleteId=${NOA}`, body: '3 או יותר ברצף · מתאמנים שנוספו היום: 1' });
    expect(`${mine.title} ${mine.body}`).not.toContain('Noa');
  });

  it('with no coach nobody is told: not the manager, not the trainee', async () => {
    await push();
    expect(pushes.some((p) => [MANAGER, GIL, NOA, EYAL].includes(p.athleteId))).toBe(false);
  });

  it('a link to somebody who is not staff any more is not a coach to tell', async () => {
    row(NOA).academy_coach_id = LEFT;
    await push();
    expect(pushes.map((p) => p.athleteId)).toEqual([OTHER_COACH]);
  });

  it('once a day, and once for a streak', async () => {
    await push();
    expect(await push(new Date('2026-12-24T10:07:00+02:00'))).toBe(0);
    vi.setSystemTime(new Date('2026-12-25T10:02:00+02:00'));
    expect(await push(new Date('2026-12-25T10:02:00+02:00'))).toBe(0);
    vi.setSystemTime(NOW);
    expect(pushes).toHaveLength(2);
  });

  it('coaches that were not read: nothing is sent', async () => {
    failTable = 'academy_trainee_coaches';
    await expect(push()).rejects.toBeTruthy();
    expect(pushes).toEqual([]);
  });

  it('only in the 10:00 hour', async () => {
    expect(await push(new Date('2026-12-24T09:59:00+02:00'))).toBe(0);
    expect(await push(new Date('2026-12-24T11:00:00+02:00'))).toBe(0);
  });
});

describe('the ledger', () => {
  beforeEach(() => { setting({ on: true, count: 3 }); flag(true); });

  it('sent: every row is finished, and none is reported as cut', async () => {
    expect(await push()).toBe(2);
    expect(written()).toEqual([DAY_ROW, streakRow(COACH, NOA), streakRow(OTHER_COACH, EYAL)].sort());
    expect(db.tables.scheduled_notifications.every((r) => r.body_en === null)).toBe(true);
    const reported: string[] = [];
    await reportUnfinished(db.client as never, new Date('2026-12-24T10:32:00+02:00'), (step) => { reported.push(step); });
    expect(reported).toEqual([]);
  });

  it('nobody to tell: the day is finished, and not read again', async () => {
    for (const id of [NOA, EYAL, GIL]) ran(id, '2026-12-23');
    expect(await push()).toBe(0);
    expect(db.tables.scheduled_notifications).toEqual([expect.objectContaining({ url: DAY_ROW, body_en: null })]);
    const before = db.log.filter((l) => l.table === 'weekly_plans').length;
    expect(await push(LATER)).toBe(0);
    expect(db.log.filter((l) => l.table === 'weekly_plans')).toHaveLength(before);
  });

  it.each<[string, Result | Error]>([
    ['it threw', new Error('down')],
    ['no device and no inbox row', { subscriptions: 1, delivered: 0, lost: true }],
  ])('a send that failed (%s) is given back and goes out once at the next run; the other coach is not told again', async (_name, answer) => {
    answers.set(COACH, answer);
    expect(await push()).toBe(1);
    expect(written()).toEqual([streakRow(OTHER_COACH, EYAL)]);
    answers.clear();
    expect(await push(LATER)).toBe(1);
    expect(await push(LAST)).toBe(0);
    expect(pushes.map((p) => p.athleteId)).toEqual([OTHER_COACH, COACH]);
    expect(db.tables.scheduled_notifications.every((r) => r.body_en === null)).toBe(true);
  });

  it('a coach told by an earlier run of the hour gets no second message, whoever joined the list since', async () => {
    answers.set(COACH, new Error('down'));
    await push();
    row(GIL).academy_coach_id = OTHER_COACH;
    answers.clear();
    await push(LATER);
    expect(pushes.map((p) => p.athleteId)).toEqual([OTHER_COACH, COACH]);
  });

  it('one that may have arrived is not sent again', async () => {
    answers.set(COACH, { subscriptions: 1, delivered: 0, lost: true, unsure: true });
    await push();
    answers.clear();
    expect(await push(LATER)).toBe(0);
    expect(pushes.map((p) => p.athleteId)).toEqual([OTHER_COACH]);
  });

  it('the ledger was not read: nothing is sent and nothing is claimed; the next run sends', async () => {
    failTable = 'scheduled_notifications'; failOp = 'select';
    expect(await push()).toBe(0);
    expect(pushes).toEqual([]);
    expect(written()).toEqual([]);
    failTable = null;
    expect(await push(LATER)).toBe(2);
  });

  it('something else was not read: the day is given back, and the next run sends', async () => {
    failTable = 'weekly_plans';
    await expect(push()).rejects.toBeTruthy();
    expect(written()).toEqual([]);
    failTable = null;
    expect(await push(LATER)).toBe(2);
  });
});

describe('the switch of one coach', () => {
  /** "Is anybody on" is answered; who COACH is, which their own switch hangs on, is not. */
  const unread = () => { failRead = (q) => q.table === 'athletes' && !!q.columns?.startsWith('id, group_id, role') && q.filters.join(' ').includes(COACH); };
  beforeEach(() => { setting({ on: true, count: 3 }); flag(true); });

  it('not read: the day is not finished, the other coach is told, and this one hears once at the next run', async () => {
    unread();
    expect(await push()).toBe(1);
    expect(pushes.map((p) => p.athleteId)).toEqual([OTHER_COACH]);
    expect(written()).toEqual([streakRow(OTHER_COACH, EYAL)]);
    failRead = null;
    expect(await push(LATER)).toBe(1);
    expect(await push(LAST)).toBe(0);
    expect(pushes.map((p) => p.athleteId)).toEqual([OTHER_COACH, COACH]);
    expect(written()).toContain(DAY_ROW);
  });

  it('not read for the whole hour: not asked after it, and nobody hears twice', async () => {
    unread();
    await push(); await push(LATER); await push(LAST);
    failRead = null;
    expect(await push(new Date('2026-12-24T11:00:00+02:00'))).toBe(0);
    expect(pushes.map((p) => p.athleteId)).toEqual([OTHER_COACH]);
  });

  it('read, and off for them: the day is finished', async () => {
    flag(false, 'athlete', COACH);
    expect(await push()).toBe(1);
    expect(written()).toEqual([DAY_ROW, streakRow(OTHER_COACH, EYAL)].sort());
  });
});

describe('off: nothing is sent and nobody is looked at', () => {
  const quiet = async () => {
    expect(await push()).toBe(0);
    expect(pushes).toEqual([]);
    expect(db.tables.scheduled_notifications).toEqual([]);
    expect(db.log.some((l) => l.table === 'athletes' || l.table === 'weekly_plans')).toBe(false);
  };
  it('as it ships', quiet);
  it('the setting alone', async () => { setting({ on: true, count: 3 }); await quiet(); });
  it('the switch alone', async () => { flag(true); await quiet(); });
  it('the switch turned off again', async () => { setting({ on: true, count: 3 }); flag(false); await quiet(); });
  it('settings that were not read', async () => {
    setting({ on: true, count: 3 }); flag(true); failTable = 'academy_settings';
    await expect(push()).rejects.toBeTruthy();
    expect(pushes).toEqual([]);
  });
  it('on for one coach: the other hears nothing', async () => {
    setting({ on: true, count: 3 }); flag(true, 'athlete', COACH);
    await push();
    expect(pushes.map((p) => p.athleteId)).toEqual([COACH]);
  });
});
