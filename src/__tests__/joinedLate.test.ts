import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { fakeDb, type Tables } from './perf-budget/fake-db';

/**
 * R125: a training day before a member joined is not theirs. It is not "missed" in the weekly
 * summary or the week story and not in the share of the plan, unless they ran on it (as in the app). The join day is the approval; for
 * whoever has none stored, the day the account was made.
 */
const ME = '00000000-0000-4000-8000-0000000000b1';
const WEEK = '2026-12-13'; // Sunday
const tables: Tables = {};
const db = fakeDb(tables);
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db, createServerClientWithAuth: async () => db }));
vi.mock('@/lib/day-session/week-merge', async (o) => ({ ...(await o<object>()), daySessionWorkouts: async () => [] }));

vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<object>()), requireCallerForAthlete: async () => ({ denied: null, caller: { athleteId: ME, isStaff: false, isSuperUser: false } }),
}));

const { joinedOn, joiningApproval } = await import('@/lib/athletes/joined');
const { clearYouthCache } = await import('@/lib/youth/world');
const { loadWeekStory, loadWeekSummary } = await import('@/lib/week-story/server');

const day = (dayOfWeek: number, km: number) => ({ dayOfWeek, name: 'Easy', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: km * 1000, targetType: 'no_target' }] });
const run = (date: string, km: number) => ({ id: `run-${date}`, athlete_id: ME, activity_name: 'Run', activity_type: 'running', start_time: `${date}T07:00:00`, distance: km * 1000, duration: km * 300 });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-19T21:00:00Z'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  clearYouthCache();
  Object.assign(tables, {
    athletes: [{ id: ME, name: 'Runner', coach_id: COACH_ID, group_id: 'g1', status: 'active', approved: true, is_academy: false, is_youth: false, is_test_account: false }],
    athlete_pack_history: [],
    groups: [{ id: 'g1', name: 'Group 1', coach_id: COACH_ID }],
    // Sunday 10, Monday 10, Tuesday 12, Thursday 8.
    weekly_plans: [{ id: 'club', coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-12T09:00:00Z', parsed_workouts: { workouts: [day(0, 10), day(1, 10), day(2, 12), day(4, 8)] } }],
    // Before joining they ran 5 on Monday; Thursday's as planned.
    athlete_activities: [run('2026-12-14', 5), run('2026-12-17', 8)],
  });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const joined = (approved_at: string | null, created_at = '2026-12-01T10:00:00Z') => Object.assign(tables.athletes[0], { approved_at, created_at });
const summary = async () => {
  const s = (await loadWeekSummary(db as never, ME, { weekStart: '2026-12-14', weekEnd: '2026-12-20' }))!;
  return { missed: s.missed.map((m) => m.dayOfWeek), share: s.numbers.planShare, sessions: [s.numbers.sessionsDone, s.numbers.sessionsPlanned], km: s.numbers.km };
};
const story = async () => {
  const s = (await loadWeekStory(db as never, ME, '2026-12-19', 23))!;
  return { planned: s.plannedKm, missed: s.missed.flatMap((m, d) => (m ? [d] : [])), share: s.numbers.planShare, km: s.numbers.km };
};

describe('the day they joined', () => {
  it('the approval, else the account; Israel\'s date; nothing known is null', () => {
    expect(joinedOn({ approved_at: '2026-12-15T09:00:00Z', created_at: '2026-12-01T09:00:00Z' })).toBe('2026-12-15');
    expect(joinedOn({ approved_at: null, created_at: '2026-01-01T09:00:00Z' })).toBe('2026-01-01');
    expect(joinedOn({ approved_at: '2026-12-15T22:30:00Z', created_at: '2026-12-15T20:00:00Z' })).toBe('2026-12-16');
    for (const x of [null, {}, { created_at: 'x' }]) expect(joinedOn(x)).toBeNull();
  });
});

it('a member of long standing approved again: that is not the day they joined, and no week is lost', async () => {
  const again = { approved_at: '2026-12-15T08:00:00Z', created_at: '2026-01-01T09:00:00Z' };
  expect(joiningApproval(again)).toBeNull();
  expect(joinedOn(again)).toBe('2026-01-01');
  joined(again.approved_at, again.created_at);
  expect(await summary()).toMatchObject({ missed: [0, 1, 2], share: 13 / 40 });
  for (const x of [null, {}, { approved_at: again.approved_at }, { ...again, created_at: 'x' }]) expect(joiningApproval(x)).toBeNull();
});

describe('the week they joined in', () => {
  it('summary: a day before is not missed and not in the share, but one they ran on is, as in the app', async () => {
    joined('2026-12-15T08:00:00Z'); // Tuesday
    expect(await summary()).toEqual({ missed: [2], share: 13 / 30, sessions: [2, 3], km: 13 }); // Sunday is out, Monday was run
    joined(null, '2026-12-15T08:00:00Z'); // no approval stored: the account
    expect(await summary()).toMatchObject({ missed: [2], share: 13 / 30 });
  });
  it('story: the same days', async () => {
    joined('2026-12-15T08:00:00Z');
    expect(await story()).toEqual({ planned: [0, 10, 12, 0, 8, 0, 0], missed: [2], share: 13 / 30, km: 13 });
  });
  it('joined after the week\'s last training day, with no run on one: no plan to be measured by', async () => {
    joined('2026-12-18T08:00:00Z');
    expect(await summary()).toMatchObject({ missed: [], share: 13 / 18 }); // Monday and Thursday, both run
    tables.athlete_activities = [run('2026-12-16', 13)]; // Wednesday, nothing planned
    expect(await summary()).toEqual({ missed: [], share: null, sessions: [null, null], km: 13 });
    expect(await story()).toMatchObject({ planned: null, missed: [], share: null });
  });
});

it('a member from before the week, or with no date at all: as it was', async () => {
  const before = { missed: [0, 1, 2], share: 13 / 40, sessions: [1, 4], km: 13 };
  expect(await summary()).toMatchObject({ ...before, sessions: [expect.any(Number), 4] });
  joined('2026-12-13T08:00:00Z'); // the week's own Sunday
  expect(await summary()).toMatchObject({ missed: [0, 1, 2], share: 13 / 40 });
  expect(await story()).toMatchObject({ planned: [10, 10, 12, 0, 8, 0, 0], missed: [0, 1, 2], share: 13 / 40 });
});

it('GET /api/athletes/me: approvedAt only when it is the approval that let them in', async () => {
  const { GET } = await import('@/app/api/athletes/me/route');
  const { NextRequest } = await import('next/server');
  const me = async () => (await (await GET(new NextRequest(`http://x/api/athletes/me?id=${ME}`))).json()).athlete;
  joined('2026-12-15T08:00:00Z');
  expect(await me()).toMatchObject({ memberSince: '2026-12-01T10:00:00Z', approvedAt: '2026-12-15T08:00:00Z' });
  for (const [approved, created] of [[null, '2026-12-01T10:00:00Z'], ['2026-12-15T08:00:00Z', '2026-01-01T10:00:00Z']] as const) {
    joined(approved, created);
    const a = await me();
    expect(a.memberSince).toBe(created);
    expect(a).not.toHaveProperty('approvedAt');
  }
});

describe('the member read of the week summary', () => {
  it('fails: an error, never "no runs that week"', async () => {
    const broken = { ...(db as object), from: (t: string) => {
      const q = (db as unknown as { from: (t: string) => Record<string, unknown> }).from(t);
      if (t !== 'athletes') return q;
      const failed: unknown = new Proxy({}, { get: (_o, k) => (k === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: '57014', message: 'timeout' } }).then(ok) : () => failed) });
      return failed;
    } };
    await expect(loadWeekSummary(broken as never, ME, { weekStart: '2026-12-14', weekEnd: '2026-12-20' })).rejects.toBeTruthy();
  });
});
