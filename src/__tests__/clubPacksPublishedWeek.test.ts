import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { clubWeeksDb } from './helpers/club-weeks';

/** The pack's week, as its members and as staff read it: the published weeks, and the latest rows. Synthetic data only. */
let db: ReturnType<typeof clubWeeksDb>;
let caller: Record<string, unknown>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true, enablementRows: async () => [] }));
const { GET } = await import('@/app/api/packs/[id]/week-aggregate/route');

const LAST = '2026-12-06', WEEK = '2026-12-13';
const km = (n: number) => ({ workouts: [1, 2].map((dayOfWeek) => ({ dayOfWeek, name: 'Run', steps: [], distanceMinKm: n, distanceMaxKm: n })) });
const packs = (n: number) => ({ group1: km(n), group2: km(n), group3: km(n) });
/** Planned km of last week and of this one, for the whole pack of four. */
const planned = async (staff = false, pack = 'g1') => {
  caller = { athleteId: `${pack}-0`, isStaff: staff, isSuperUser: false };
  const res = await GET(new Request(`http://x/api/packs/${pack}/week-aggregate`), { params: Promise.resolve({ id: pack }) });
  expect(res.status).toBe(200);
  return (await res.json()).trend.slice(-2).map((t: { kmPlanned: number }) => t.kmPlanned);
};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-16T10:00:00Z') });
  db = clubWeeksDb({
    athletes: ['id', 'coach_id', 'name', 'group_id', 'created_at', 'status', 'approved'], groups: ['id', 'name', 'coach_id', 'pace_profile'],
    athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'activity_type', 'source'],
    athlete_pack_history: ['id', 'athlete_id', 'group_id', 'from_date', 'created_at', 'changed_by'],
  });
  ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].forEach((marathonGoal, i) => db.tables.groups.push({ id: `g${i + 1}`, name: `Group ${i + 1}`, coach_id: COACH_ID, pace_profile: { marathonGoal } }));
  for (const g of ['g1', 'g3']) for (let i = 0; i < 4; i++) db.tables.athletes.push({ id: `${g}-${i}`, coach_id: COACH_ID, name: 'r', group_id: g, created_at: '2025-01-01T00:00:00Z', status: 'active', approved: true });
  for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockClear().mockImplementation(() => {});
});
afterEach(() => vi.useRealTimers());

describe("GET /api/packs/:id/week-aggregate, a week that is only a draft", () => {
  it('published weeks: the same for a member and for staff', async () => {
    db.week(LAST, 'partial', packs(5)); db.week(WEEK, 'pushed', packs(10));
    expect(await planned()).toEqual([40, 80]);
    expect(await planned(true)).toEqual([40, 80]);
  });
  it('a draft alone: nothing planned for a member; staff see it', async () => {
    db.week(LAST, 'pushed', packs(5)); db.week(WEEK, 'draft', packs(20));
    expect(await planned()).toEqual([40, 0]);
    expect(await planned(true)).toEqual([40, 160]);
    expect(console.warn).not.toHaveBeenCalled();
  });
  it('a draft beside or over a published week: the published one', async () => {
    db.week(LAST, 'pushed', packs(5)); db.week(LAST, 'draft', packs(20));
    db.week(WEEK, 'draft', packs(20)); db.sent(WEEK, km(10));
    expect(await planned()).toEqual([40, 80]);
    expect(await planned(true)).toEqual([160, 160]);
  });
  it("a sent copy with pack 1's paces alone: pack 1's only", async () => {
    db.week(WEEK, 'draft', packs(20)); db.sent(WEEK, km(10), { source: { kind: 'pwa' } });
    expect(await planned()).toEqual([0, 80]);
    expect(await planned(false, 'g3')).toEqual([0, 0]);
  });
  it('not read: that week alone has no plan, and it is logged', async () => {
    db.week(LAST, 'pushed', packs(5)); db.week(WEEK, 'draft', packs(20)); db.sent(WEEK, km(10)); db.fails('weekly_plan_versions');
    expect(await planned()).toEqual([40, 0]);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('club.pack-week'));
  });
});
