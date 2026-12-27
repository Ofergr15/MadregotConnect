// A youth's plan is only the week written for them (Y2), also off the home and week screens: the profile's
// plan km, plan match after a run, the week story, the weekly summary and the feedback prompt. It only
// narrows: every adult below gets the numbers they had, but an academy trainee with no pack and no own week (S37). Real routes and readers, synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { fakeDb, type Tables } from './perf-budget/fake-db';
import { failingReads, filtersBy } from './helpers/failing-reads';

const ADULT = '00000000-0000-4000-8000-0000000000b1';
const LEFT = '00000000-0000-4000-8000-0000000000b2';    // left the academy; their old week is still there
const TRAINEE = '00000000-0000-4000-8000-0000000000b3'; // in the academy, with a week of their own
const ONLY = '00000000-0000-4000-8000-0000000000b4';    // in the academy, no pack, no week of their own
const YOUTH = '00000000-0000-4000-8000-0000000000b5';   // in a pack, no week of their own
const YOUTH_OWN = '00000000-0000-4000-8000-0000000000b6';
const WEEK = '2026-12-13';
const TUESDAY = '2026-12-15';

const state = vi.hoisted(() => ({ me: '', unread: false, packsUnread: false, ruleFrom: '2000-01-02' as string | null }));
vi.mock('@/lib/plans/club-week-from', () => ({ get CLUB_WEEK_RULE_FROM() { return state.ruleFrom; } }));
const tables: Tables = {};
const db = failingReads(fakeDb(tables), (t, c) => (state.unread && t === 'athletes' && filtersBy(c, 'eq', 'is_youth')) || (state.packsUnread && t === 'athlete_pack_history'));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db, createServerClientWithAuth: async () => db }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: state.me, isStaff: false, isSuperUser: false, roles: [] } }),
}));
const day = (dayOfWeek: number, km: number) => ({ dayOfWeek, name: 'Intervals', workoutName: 'Intervals', steps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: km * 1000, targetType: 'no_target' }] });
// The club's one-day session on Thursday.
vi.mock('@/lib/day-session/week-merge', async (o) => ({
  ...(await o<typeof import('@/lib/day-session/week-merge')>()),
  daySessionWorkouts: async () => [day(4, 5)],
}));

const { clearYouthCache } = await import('@/lib/youth/world');
const { loadWeekStory, loadWeekSummary } = await import('@/lib/week-story/server');
const { plannedKindForDate } = await import('@/lib/feedback/prompts-server');
const statsRoute = await import('@/app/api/athletes/[id]/stats/route');
const matchRoute = await import('@/app/api/activities/[id]/plan-match/route');

const stats = async (id: string) => {
  state.me = id;
  const res = await statsRoute.GET(new Request(`http://x/api/athletes/${id}/stats?weeks=1&runs=1`), { params: Promise.resolve({ id }) });
  expect(res.status).toBe(200);
  return (await res.json()).planKm as number | null;
};
const match = async (id: string) => {
  state.me = id;
  const res = await matchRoute.GET(new Request('http://x/api/activities/r/plan-match'), { params: Promise.resolve({ id: `run-${id}` }) });
  return { status: res.status, body: await res.json() };
};
const story = async (id: string) => {
  const s = await loadWeekStory(db as never, id, '2026-12-19', 23);
  expect(s?.numbers).toMatchObject({ km: 8, runs: 1 });
  return { plannedKm: s!.plannedKm, sessions: s!.numbers.sessionsPlanned };
};
const summary = async (id: string) => {
  const s = await loadWeekSummary(db as never, id, { weekStart: '2026-12-14', weekEnd: '2026-12-20' });
  expect(s?.numbers).toMatchObject({ km: 8, runs: 1 });
  return { share: s!.numbers.planShare, sessions: s!.numbers.sessionsPlanned, missed: s!.missed.length };
};
const kind = (id: string) => plannedKindForDate(db as never, TUESDAY, id);

const plan = (id: string, athlete: string | null, km: number) => ({ id, coach_id: COACH_ID, athlete_id: athlete, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-12T09:00:00Z', parsed_workouts: { workouts: [day(2, km)] } });
const person = (id: string, over: object = {}) => ({ id, name: 'Runner', coach_id: COACH_ID, group_id: 'g1', status: 'active', approved: true, is_academy: false, is_youth: false, is_test_account: false, ...over });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-16T09:00:00Z'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  clearYouthCache();
  state.unread = false;
  state.packsUnread = false;
  state.ruleFrom = '2000-01-02';
  const people = [
    person(ADULT), person(LEFT), person(TRAINEE, { is_academy: true }), person(ONLY, { is_academy: true, group_id: null }),
    person(YOUTH, { is_youth: true }), person(YOUTH_OWN, { is_youth: true }),
  ];
  Object.assign(tables, {
    athletes: people,
    athlete_pack_history: [],
    groups: [{ id: 'g1', name: 'Group 1', coach_id: COACH_ID }],
    weekly_plans: [plan('club', null, 12), plan('left', LEFT, 7), plan('trainee', TRAINEE, 7), plan('youth', YOUTH_OWN, 7)],
    athlete_activities: people.map((p) => ({ id: `run-${p.id}`, athlete_id: p.id, activity_name: 'Run', activity_type: 'running', start_time: `${TUESDAY}T07:00:00`, distance: 8000, duration: 2700 })),
  });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

// [who, id, the plan's km on Tuesday]; the club's one-day session (5 km) comes on top.
const ADULTS = [
  ['a club member', ADULT, 12], ['someone who left the academy', LEFT, 12],
  ['an academy trainee with their own week', TRAINEE, 7], ['an academy-only trainee', ONLY, 12],
] as const;
// Not theirs since S37 (R2-07): with no pack and no week of their own there is no plan, so no number of the club's.
const WITH_PLAN = ADULTS.filter(([, id]) => id !== ONLY);

describe('adults: the numbers they had', () => {
  it.each(WITH_PLAN)('%s: stats', async (_who, id, km) => { expect(await stats(id)).toBe(km + 5); });
  it.each(WITH_PLAN)('%s: plan match after a run', async (_who, id, km) => {
    expect(await match(id)).toMatchObject({ status: 200, body: { matched: true, targetKm: km, pct: Math.round((8 / km) * 100) } });
  });
  it.each(WITH_PLAN)('%s: week story', async (_who, id, km) => {
    expect(await story(id)).toEqual({ plannedKm: [0, 0, km, 0, 5, 0, 0], sessions: 2 });
  });
  it.each(WITH_PLAN)('%s: weekly summary', async (_who, id, km) => {
    expect(await summary(id)).toMatchObject({ share: 8 / (km + 5), sessions: 2 });
  });
  it.each(WITH_PLAN)('%s: feedback prompt', async (_who, id) => { expect(await kind(id)).toBe('quality'); });
});

describe('an academy trainee with no pack and no week of their own: no club plan (S37)', () => {
  it('plan match after a run, and the feedback prompt', async () => {
    expect(await match(ONLY)).toEqual({ status: 200, body: { matched: false } });
    expect(await kind(ONLY)).toBeNull();
  });
  it('stats, week story and weekly summary', async () => {
    expect(await stats(ONLY)).toBeNull();
    expect(await story(ONLY)).toEqual({ plannedKm: null, sessions: null });
    expect(await summary(ONLY)).toEqual({ share: null, sessions: null, missed: 0 });
  });
  it('in a pack when that week started: the club\'s week was theirs', async () => {
    // Taken out of it the day after: a move out leaves its own row, like every move.
    tables.athlete_pack_history = [
      { athlete_id: ONLY, group_id: 'g1', from_date: '2026-11-01', created_at: '2026-11-01T09:00:00Z' },
      { athlete_id: ONLY, group_id: null, from_date: '2026-12-14', created_at: '2026-12-14T09:00:00Z' },
    ];
    expect(await stats(ONLY)).toBe(17);
    expect(await story(ONLY)).toEqual({ plannedKm: [0, 0, 12, 0, 5, 0, 0], sessions: 2 });
    expect(await summary(ONLY)).toMatchObject({ share: 8 / 17, sessions: 2 });
    expect(await match(ONLY)).toMatchObject({ body: { matched: true, targetKm: 12 } });
    expect(await kind(ONLY)).toBe('quality');
  });
});

describe('a youth with no week of their own: no club plan', () => {
  it('stats', async () => { expect(await stats(YOUTH)).toBeNull(); });
  it('plan match after a run', async () => { expect(await match(YOUTH)).toEqual({ status: 200, body: { matched: false } }); });
  it('week story: the story stays, without a plan', async () => { expect(await story(YOUTH)).toEqual({ plannedKm: null, sessions: null }); });
  it('weekly summary: the summary stays, without a plan', async () => { expect(await summary(YOUTH)).toEqual({ share: null, sessions: null, missed: 0 }); });
  it('feedback prompt', async () => { expect(await kind(YOUTH)).toBeNull(); });
});

it('a youth with a week of their own: that week, without the club\'s one-day session', async () => {
  expect(await stats(YOUTH_OWN)).toBe(7);
  expect(await match(YOUTH_OWN)).toMatchObject({ body: { matched: true, targetKm: 7 } });
  expect(await story(YOUTH_OWN)).toEqual({ plannedKm: [0, 0, 7, 0, 0, 0, 0], sessions: 1 });
  expect(await summary(YOUTH_OWN)).toMatchObject({ share: 8 / 7, sessions: 1 });
  expect(await kind(YOUTH_OWN)).toBe('quality');
});

it("which pack they were in, not read: an error on the run, no kind of day; with a week of their own nothing changes", async () => {
  state.packsUnread = true;
  expect(await match(ONLY)).toEqual({ status: 500, body: { error: 'plan-match-failed' } });
  expect(await kind(ONLY)).toBeNull();
  expect(await match(TRAINEE)).toMatchObject({ status: 200, body: { targetKm: 7 } });
  expect(await kind(TRAINEE)).toBe('quality');
});

describe('the youth list not read: no club plan, and the rest of the page stays', () => {
  beforeEach(() => { state.unread = true; });
  it.each([['an adult', ADULT], ['a youth', YOUTH]])('%s', async (_who, id) => {
    expect(await stats(id)).toBeNull();
    // "No plan that day" would be a guess: the app has a line of its own for a failed read.
    expect(await match(id)).toEqual({ status: 500, body: { error: 'plan-match-failed' } });
    expect(await story(id)).toEqual({ plannedKm: null, sessions: null });
    expect(await summary(id)).toEqual({ share: null, sessions: null, missed: 0 });
    expect(await kind(id)).toBeNull();
  });
  it('a week of their own is still theirs', async () => {
    expect(await stats(TRAINEE)).toBe(7);
    expect(await match(TRAINEE)).toMatchObject({ status: 200, body: { targetKm: 7 } });
    expect(await story(TRAINEE)).toMatchObject({ plannedKm: [0, 0, 7, 0, 0, 0, 0] });
    expect(await kind(TRAINEE)).toBe('quality');
  });
});

describe.each([['before the rule\'s first week', '2026-12-20'], ['with no first week set', null]])('a week %s keeps the plan it was told by', (_when, from) => {
  beforeEach(() => { state.ruleFrom = from; });
  it.each([['an academy-only trainee', ONLY], ['a youth', YOUTH]])('%s', async (_who, id) => {
    expect(await stats(id)).toBe(17);
    expect(await match(id)).toMatchObject({ body: { matched: true, targetKm: 12 } });
    expect(await story(id)).toEqual({ plannedKm: [0, 0, 12, 0, 5, 0, 0], sessions: 2 });
    expect(await kind(id)).toBe('quality');
  });
});
