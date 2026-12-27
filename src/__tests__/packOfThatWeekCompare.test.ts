import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { fakeDb, type Tables } from './perf-budget/fake-db';
import { failingReads } from './helpers/failing-reads';

/**
 * R125-07: a week before somebody changed pack was compared with the pack they are in today. The
 * averages go by everybody's pack when that week started; the place in the pack (which names
 * pack-mates in the story) is only given for a week in the pack of today.
 */
const WEEK = '2026-12-07'; // Monday
const NEXT = '2026-12-14';
const tables: Tables = {};
const state = { unread: false };
const db = failingReads(fakeDb(tables), (t) => state.unread && t === 'athlete_pack_history');
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db, createServerClientWithAuth: async () => db }));
vi.mock('@/lib/day-session/week-merge', async (o) => ({ ...(await o<object>()), daySessionWorkouts: async () => [] }));

const { clearYouthCache } = await import('@/lib/youth/world');
const { loadWeekCompare } = await import('@/lib/week-story/compare-server');
const { loadWeekStory, loadWeekSummary } = await import('@/lib/week-story/server');

const person = (id: string, group_id: string | null) => ({ id, name: `Runner-${id} X`, avatar_url: null, coach_id: COACH_ID, group_id, status: 'active', approved: true, is_academy: false, is_youth: false, is_test_account: false });
const run = (id: string, date: string, km: number) => ({ id: `${id}-${date}`, athlete_id: id, activity_name: 'Run', activity_type: 'running', start_time: `${date}T07:00:00`, distance: km * 1000, duration: km * 300 });
const move = (athlete_id: string, from: string | null, to: string | null, day: string) => [
  { id: `${athlete_id}0`, athlete_id, group_id: from, from_date: '2000-01-01', created_at: '2026-01-01T00:00:00Z' },
  { id: `${athlete_id}1`, athlete_id, group_id: to, from_date: day, created_at: `${day}T08:00:00Z` },
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-19T21:00:00Z'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  clearYouthCache();
  state.unread = false;
  const slow = ['s1', 's2', 's3'], fast = ['f1', 'f2', 'f3'];
  Object.assign(tables, {
    // `me` and `gone` were in the slow pack until Sunday 13.12.
    athletes: [person('me', 'fast'), person('gone', null), ...slow.map((id) => person(id, 'slow')), ...fast.map((id) => person(id, 'fast'))],
    groups: [{ id: 'fast', name: 'Group 1', coach_id: COACH_ID }, { id: 'slow', name: 'Group 3', coach_id: COACH_ID }],
    athlete_pack_history: [...move('me', 'slow', 'fast', '2026-12-13'), ...move('gone', 'slow', null, '2026-12-13')],
    weekly_plans: [],
    athlete_activities: [WEEK, NEXT].flatMap((d) => [run('me', d, 40), run('gone', d, 40), ...slow.map((id) => run(id, d, 30)), ...fast.map((id) => run(id, d, 80))]),
  });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const compare = async (week: string) => {
  const c = (await loadWeekCompare(db as never, 'me', week))!;
  return { mine: c.group && { id: c.group.groupId, rank: c.group.myRank, avg: c.group.avgKm, members: c.group.members }, all: c.groups.map((g) => [g.groupId, g.members, g.avgKm]) };
};
const rank = async (week: string) => (await loadWeekSummary(db as never, 'me', { weekStart: week, weekEnd: week === WEEK ? '2026-12-13' : '2026-12-20' }))!.numbers.packRank;

// A pack with fewer than four who ran that week is not compared (lib/week-story/compare.ts).
describe('the averages', () => {
  it('a week before the move: the pack of that week, also for whoever has none today', async () => {
    expect(await compare(WEEK)).toEqual({ mine: { id: 'slow', rank: 1, avg: 34, members: 5 }, all: [['slow', 5, 34]] });
  });
  it('from the move on: the new pack', async () => {
    expect(await compare(NEXT)).toEqual({ mine: { id: 'fast', rank: 4, avg: 70, members: 4 }, all: [['fast', 4, 70]] });
  });
  it('nobody moved, or the moves could not be read: today\'s packs, as before', async () => {
    const today = { mine: { id: 'fast', rank: 4, avg: 70, members: 4 }, all: [['fast', 4, 70]] };
    state.unread = true;
    expect(await compare(WEEK)).toEqual(today);
    state.unread = false;
    tables.athlete_pack_history = [];
    expect(await compare(WEEK)).toEqual(today);
  });
});

describe('the place in the pack', () => {
  it('none for a week before the move; after it, no "last week" from the old pack', async () => {
    expect(await rank(WEEK)).toBeNull();
    expect(await rank(NEXT)).toEqual({ rank: 4, of: 4, lastRank: null });
  });
  it('a pack-mate who came later is not in the week before they came', async () => {
    tables.athlete_pack_history = move('f1', 'slow', 'fast', '2026-12-13');
    expect(await rank(WEEK)).toMatchObject({ rank: 3, of: 3 });
    expect(await rank(NEXT)).toEqual({ rank: 4, of: 4, lastRank: 3 });
  });
  it('the story names today\'s pack-mates only', async () => {
    const s = (await loadWeekStory(db as never, 'me', '2026-12-19', 23))!;
    expect(s.pack!.top.map((x) => x.name).sort()).toEqual(['Runner-f1', 'Runner-f2', 'Runner-f3', 'Runner-me']);
    tables.athlete_pack_history = move('me', 'slow', 'fast', '2026-12-17');
    expect((await loadWeekStory(db as never, 'me', '2026-12-19', 23))!.pack).toBeNull();
  });
  it('the moves could not be read: as before', async () => {
    state.unread = true;
    expect(await rank(WEEK)).toMatchObject({ rank: 4, of: 4 });
  });
});
