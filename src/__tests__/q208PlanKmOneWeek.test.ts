import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb, type Tables } from './perf-budget/fake-db';
import { COACH_ID } from '@/lib/constants';
import { expectIosContract } from './helpers/ios-contract';

/**
 * Q-208 / Q-220 (design/findings/q208-q220-km-mismatch.md §3, items 1-3): השבוע
 * (/api/dashboard/weekly), the profile's plan km (/api/athletes/[id]/stats) and the feed's
 * "השבוע שלי" (/api/feed/my-week) read ONE plan week, by ONE rule (Saturday 20:00 Israel
 * rollover), the same lane's target band, and never a draft for a member.
 * The real routes run against an in-memory Supabase; only auth and the flag are faked.
 */

const ME = '11111111-1111-4111-8111-111111111111';
const STAFF = '22222222-2222-4222-8222-222222222222';

const run = (dayOfWeek: number, m: number, extra: Record<string, unknown> = {}) => ({
  dayOfWeek, name: 'ריצה', type: 'easy', steps: [{ type: 'run', durationType: 'distance', durationValue: m }], ...extra,
});
/** Three pre-split lanes: lane 1 is short, lane 3 (the caller's) longer, with an optional evening. */
const lanes = (base: number) => ({
  group1: { workouts: [run(0, base * 1000), run(2, 5000)] },
  group2: { workouts: [run(0, (base + 1) * 1000), run(2, 6000)] },
  group3: { workouts: [run(0, (base + 2) * 1000), run(2, 12000), run(4, 8000, { optional: true })] },
});
const row = (week: string, status: string, parsed: unknown) => ({
  id: `p-${week}-${status}`, coach_id: COACH_ID, athlete_id: null, week_start_date: week, status,
  parsed_workouts: parsed, created_at: `${week}T06:00:00Z`,
});

const tables: Tables = {};
const db = fakeDb(tables);
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db, createServerClientWithAuth: async () => db }));

let caller: Record<string, unknown> = {};
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true, readClubEnablementRows: async () => ({ rows: [], failed: false }) }));
// The in-memory client does not model the `groups!group_id` embed; the pack itself is not under test.
vi.mock('@/lib/feed/my-week', async (orig) => ({
  ...(await orig<typeof import('@/lib/feed/my-week')>()),
  callerPack: async () => ({ id: 'g3', name: 'Group 3', groupIndex: 3 }),
}));

const member = { athleteId: ME, isStaff: false, isSuperUser: false, roles: [] };
const staff = { athleteId: STAFF, isStaff: true, isSuperUser: false, roles: ['coach'] };

const dashboard = await import('@/app/api/dashboard/weekly/route');
const stats = await import('@/app/api/athletes/[id]/stats/route');
const myWeek = await import('@/app/api/feed/my-week/route');

const req = (path: string) => new Request(`http://x${path}`, { headers: { authorization: 'Bearer t' } });
const getDashboard = async () => (await dashboard.GET(req('/api/dashboard/weekly'))).json();
const getStats = async (q = '') => (await stats.GET(req(`/api/athletes/${ME}/stats?weeks=1&runs=1${q}`), { params: Promise.resolve({ id: ME }) })).json();
const getMyWeek = async () => (await myWeek.GET(req('/api/feed/my-week'))).json();

function seed(plans: unknown[]) {
  for (const k of Object.keys(tables)) delete tables[k];
  Object.assign(tables, {
    weekly_plans: plans,
    athletes: [
      { id: ME, coach_id: COACH_ID, status: 'active', name: 'Me', group_id: 'g3', is_academy: false },
      { id: STAFF, coach_id: COACH_ID, status: 'active', name: 'Coach', group_id: null, is_academy: false },
    ],
    groups: ['2:30', '2:35', '2:45'].map((marathonGoal, i) => ({ id: `g${i + 1}`, name: `Group ${i + 1}`, coach_id: COACH_ID, pace_profile: { marathonGoal } })),
  });
}

// Saturday 2026-12-19; Israel is UTC+2 in December.
const BEFORE = '2026-12-19T17:59:00Z'; // 19:59 Israel
const AFTER = '2026-12-19T18:01:00Z'; // 20:01 Israel

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { caller = member; });

describe('one week rule: Saturday 20:00 Israel rolls all three routes together', () => {
  beforeEach(() => seed([row('2026-12-13', 'pushed', lanes(10)), row('2026-12-20', 'pushed', lanes(20))]));

  it('19:59 — this week on השבוע, the profile and the feed card', async () => {
    vi.setSystemTime(new Date(BEFORE));
    const [d, s, f] = await Promise.all([getDashboard(), getStats(), getMyWeek()]);
    expect(d.currentWeekStart).toBe('2026-12-13');
    expect(s.planKmWeek.planWeekStart).toBe('2026-12-13');
    expect(f.weekStart).toBe('2026-12-13');
    expect(s.planKm).toBe(24); // lane 3: 12 + 12, the optional evening out
  });

  it('20:01 — next week on all three', async () => {
    vi.setSystemTime(new Date(AFTER));
    const [d, s, f] = await Promise.all([getDashboard(), getStats(), getMyWeek()]);
    expect(d.currentWeekStart).toBe('2026-12-20');
    expect(s.planKmWeek.planWeekStart).toBe('2026-12-20');
    expect(f.weekStart).toBe('2026-12-20');
    expect(s.planKm).toBe(34); // next week's lane 3: 22 + 12
    expect(f.days.map((x: { date: string }) => x.date)).toEqual(['2026-12-20', '2026-12-22', '2026-12-24']);
  });
});

describe('one target: dashboard weekTarget == stats planKm / planKmMax for the same week and lane', () => {
  beforeEach(() => seed([row('2026-12-13', 'pushed', lanes(10))]));

  it('the caller lane band on both, not the whole plan ceiling', async () => {
    vi.setSystemTime(new Date(BEFORE));
    const [d, s] = await Promise.all([getDashboard(), getStats()]);
    expectIosContract('dashboard.weekly', d);
    expectIosContract('athletes.stats', s);
    expect(d.weekTarget).toEqual({ min: 24, max: 32 });
    expect(d.weekTarget.min).toBe(s.planKm);
    expect(d.weekTarget.max).toBe(s.planKmMax);
    // `weekTotalMax` stays as it was for older builds (the plan's default lane, 10 + 5).
    expect(d.weekTotalMax).toBe(15);
  });

  it('no plan → weekTarget null beside planKm null', async () => {
    seed([]);
    vi.setSystemTime(new Date(BEFORE));
    const [d, s] = await Promise.all([getDashboard(), getStats()]);
    expect(d.hasPlan).toBe(false);
    expect(d.weekTarget).toBeNull();
    expect(s.planKm).toBeNull();
    expect(s.planKmMax).toBeNull();
  });
});

describe('drafts: a draft-only week is no plan for a member, a plan for staff', () => {
  beforeEach(() => seed([row('2026-12-13', 'draft', lanes(10))]));

  it('member: planKm null, as השבוע says no plan', async () => {
    vi.setSystemTime(new Date(BEFORE));
    const [d, s] = await Promise.all([getDashboard(), getStats()]);
    expect(d.hasPlan).toBe(false);
    expect(s.planKm).toBeNull();
    expect(s.planKmMax).toBeNull();
  });

  it('staff: the draft reads as the plan', async () => {
    caller = staff;
    vi.setSystemTime(new Date(BEFORE));
    const s = await getStats();
    expect(s.planKm).toBe(24);
    expect(s.planKmMax).toBe(32);
  });

  it("staff in the owner's ?as=member preview: the member's projection, no draft", async () => {
    caller = staff;
    vi.setSystemTime(new Date(BEFORE));
    expect((await getStats('&as=member')).planKm).toBeNull();
  });

  it('a pushed row beside the draft wins for a member', async () => {
    seed([row('2026-12-13', 'draft', lanes(30)), { ...row('2026-12-13', 'pushed', lanes(10)), created_at: '2026-12-12T06:00:00Z' }]);
    vi.setSystemTime(new Date(BEFORE));
    expect((await getStats()).planKm).toBe(24);
  });
});
