import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clubWeeksDb } from './helpers/club-weeks';

/** The question after a run goes by a week the runner was given: its kind, and which run of the day it asks about. Synthetic data only. */
let db: ReturnType<typeof clubWeeksDb>;
const h = vi.hoisted(() => ({ told: vi.fn(async (_p: { url: string }) => {}) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/push', () => ({ notifyAthlete: h.told }));
vi.mock('@/lib/plan-execution/resolve', () => ({ resolveExecutionVerdict: async () => null }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => false, featureKnown: async () => false }));
vi.mock('@/lib/plans/scope-server', async (orig) => ({ ...(await orig<object>()), ownPlanRowsCount: async () => true, youthPlanReader: async () => false }));
vi.mock('@/lib/plans/club-week', async (orig) => ({ ...(await orig<object>()), withoutClubWeeksNotTheirs: async (_d: unknown, _a: unknown, rows: unknown[]) => rows }));
const { plannedKindForDate } = await import('@/lib/feedback/prompts-server');
const { notifyMainWorkoutFeedback, planTargetForDate } = await import('@/lib/post-workout');

const ME = '11111111-1111-4111-8111-111111111111', WEEK = '2026-12-13', TUE = '2026-12-15';
const week = (km: number, type = 'interval') => ({ workouts: [{ dayOfWeek: 2, name: 'Run', steps: [{ order: 1, type, durationType: 'distance', durationValue: km * 1000, targetType: 'no_target' }] }] });
const packs = (km: number, type?: string) => ({ group1: week(km, type), group2: week(km, type), group3: week(km, type) });
const kind = () => plannedKindForDate(db.client as never, TUE, ME);
const km = async () => (await planTargetForDate(TUE, ME))?.max ?? null;
/** Two runs that day, 6 km and 14 km: the one the push opens. */
const asked = async () => {
  await notifyMainWorkoutFeedback({ athleteId: ME, dateStr: TUE });
  expect(h.told).toHaveBeenCalledTimes(1);
  return new URL(h.told.mock.calls[0][0].url, 'http://x').searchParams.get('run');
};
beforeEach(() => {
  h.told.mockClear();
  db = clubWeeksDb({
    athletes: ['id', 'group_id'], feed_items: ['id', 'activity_id', 'deleted_at'],
    athlete_activities: ['id', 'garmin_activity_id', 'strava_activity_id', 'athlete_id', 'distance', 'activity_type', 'start_time', 'duration'],
    scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'body_en', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'url'],
  });
  db.tables.athletes.push({ id: ME, group_id: 'g1' });
  db.tables.athlete_activities.push(
    { id: 'short', garmin_activity_id: 1, athlete_id: ME, distance: 6000, activity_type: 'running', start_time: `${TUE}T06:00:00`, duration: 1800 },
    { id: 'long', garmin_activity_id: 2, athlete_id: ME, distance: 14000, activity_type: 'running', start_time: `${TUE}T18:00:00`, duration: 4200 });
  for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockClear().mockImplementation(() => {});
});

describe('which week decides the question', () => {
  it('published: its kind and km, also beside a newer draft', async () => {
    db.week(WEEK, 'pushed', packs(6)); db.week(WEEK, 'draft', packs(14, 'active'));
    expect([await kind(), await km()]).toEqual(['quality', 6]);
    expect(await asked()).toBe('short');
  });
  it('a draft alone decides nothing; the push still goes out, about the longest run', async () => {
    db.week(WEEK, 'draft', packs(6));
    expect([await kind(), await km()]).toEqual([null, null]);
    expect(await asked()).toBe('long');
    expect(console.warn).not.toHaveBeenCalled();
  });
  it('a draft saved over it: the copy that was sent', async () => {
    db.week(WEEK, 'draft', packs(14, 'active')); db.sent(WEEK, week(6));
    expect([await kind(), await km()]).toEqual(['quality', 6]);
    expect(await asked()).toBe('short');
  });
  it("the runner's own week: sent, it wins; an unsent draft gives way to the club's", async () => {
    db.week(WEEK, 'pushed', packs(6)); const mine = db.week(WEEK, 'draft', week(14, 'active'), { athlete_id: ME });
    expect([await kind(), await km()]).toEqual(['quality', 6]);
    mine.status = 'pushed';
    expect(await km()).toBe(14);
  });
  it.each(['weekly_plans', 'weekly_plan_versions'])('%s not read: no plan to go by, logged, and the push still goes out', async (table) => {
    db.week(WEEK, 'draft', packs(6)); db.sent(WEEK, week(6)); db.fails(table);
    await expect(kind()).rejects.toBeTruthy();
    expect(await asked()).toBe('long');
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('post-workout.plan'));
  });
});
