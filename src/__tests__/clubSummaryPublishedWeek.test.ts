import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { loadClubSummary } from '@/lib/club/summary';
import { clubWeeksDb } from './helpers/club-weeks';

/** The club summary's percentages: a runner's from the published weeks, the staff's from the latest rows. Synthetic data only. */
let db: ReturnType<typeof clubWeeksDb>;
const NOW = new Date('2026-12-16T10:00:00Z'), LAST = '2026-12-06', WEEK = '2026-12-13';
const days = (...ds: number[]) => ({ workouts: ds.map((dayOfWeek) => ({ dayOfWeek, name: 'Run', steps: [{ type: 'run', durationType: 'distance', durationValue: 10000 }] })) });
const packs = (...ds: number[]) => ({ group1: days(...ds), group2: days(...ds), group3: days(...ds) });
/** Last week and this one, of a runner who ran on Sunday only. */
const club = async (isStaff = false) => (await loadClubSummary(db.client as never, { isStaff }, NOW)).adherence.club.slice(-2);

beforeEach(() => {
  db = clubWeeksDb({
    athletes: ['id', 'coach_id', 'name', 'avatar_url', 'group_id', 'created_at', 'status', 'approved'], groups: ['id', 'name', 'coach_id', 'pace_profile'],
    athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'activity_type', 'source', 'elevation_gain'],
    athlete_pack_history: ['id', 'athlete_id', 'group_id', 'from_date', 'created_at', 'changed_by'],
    pain_reports: ['id', 'athlete_id', 'area', 'created_at', 'status'], pack_attendance: ['pack_id', 'session_date', 'athlete_id', 'status'],
  });
  db.tables.groups.push({ id: 'g1', name: 'Group 1', coach_id: COACH_ID, pace_profile: { marathonGoal: 'SUB 2:30' } });
  db.tables.athletes.push({ id: 'r', coach_id: COACH_ID, name: 'r', avatar_url: null, group_id: 'g1', created_at: '2025-01-01T00:00:00Z', status: 'active', approved: true });
  for (const day of [LAST, WEEK]) db.tables.athlete_activities.push({ id: day, athlete_id: 'r', start_time: `${day}T06:00:00Z`, distance: 10_000, duration: 3000, moving_duration: 3000, average_pace: 300, average_hr: null, activity_type: 'running', source: 'garmin' });
  for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockClear().mockImplementation(() => {});
});

describe('the club summary, a week that is only a draft', () => {
  it('published weeks: the same for a runner and for staff', async () => {
    db.week(LAST, 'partial', packs(0)); db.week(WEEK, 'pushed', packs(0, 1));
    expect(await club()).toEqual([100, 50]);
    expect(await club(true)).toEqual([100, 50]);
  });
  it('a draft alone: no percentage for a runner, never 0; staff see it', async () => {
    db.week(LAST, 'pushed', packs(0)); db.week(WEEK, 'draft', packs(0, 1));
    expect(await club()).toEqual([100, null]);
    expect(await club(true)).toEqual([100, 50]);
    expect(console.warn).not.toHaveBeenCalled();
  });
  it('a draft beside or over a published week: the published one', async () => {
    db.week(LAST, 'pushed', packs(0)); db.week(LAST, 'draft', packs(0, 1));
    db.week(WEEK, 'draft', packs(0, 1)); db.sent(WEEK, days(0));
    expect(await club()).toEqual([100, 100]);
    expect(await club(true)).toEqual([50, 50]);
  });
  it("a sent copy with pack 1's week alone: pack 1 has its percentage, the club has none", async () => {
    db.tables.groups.push({ id: 'g3', name: 'Group 3', coach_id: COACH_ID, pace_profile: { marathonGoal: 'SUB 2:45' } });
    db.tables.athletes.push({ ...db.tables.athletes[0], id: 'r3', name: 'r3', group_id: 'g3' });
    db.week(LAST, 'pushed', packs(0)); db.week(WEEK, 'draft', packs(0, 1)); db.sent(WEEK, days(0), { source: { kind: 'pwa' } });
    const { adherence } = await loadClubSummary(db.client as never, { isStaff: false }, NOW);
    expect(adherence.byPack.map((p) => [p.packId, ...p.pct.slice(-2)])).toEqual([['g1', 100, 100], ['g3', 0, null]]);
    expect(adherence.club.slice(-2)).toEqual([50, null]);
    expect(await club(true)).toEqual([50, 25]);
  });
  it('not read: that week alone has no percentage, and it is logged', async () => {
    db.week(LAST, 'pushed', packs(0)); db.week(WEEK, 'draft', packs(0, 1)); db.sent(WEEK, days(0)); db.fails('weekly_plan_versions');
    expect(await club()).toEqual([100, null]);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('club.summary'));
  });
});
