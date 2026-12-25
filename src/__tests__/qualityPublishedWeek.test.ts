import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Question 24: the 07:30 quality push and the name of a run go by the PUBLISHED club week. A draft decides neither; the
 * staff's own screens still show it. Synthetic data only.
 */
let db: ReturnType<typeof createMemoryDb>;
let down: string | null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/plans/cache', async (orig) => ({ ...(await orig<object>()), revalidateWeeklyPlans: () => {} }));
const { loadQualityWorkout, qualityPush } = await import('@/lib/quality-session/server');
const { qualityNames } = await import('@/lib/activities/quality-name');
const { recordLegacyPlanWrite } = await import('@/lib/plan-builder/server');

const WEEK = '2026-12-27', TUESDAY = '2026-12-29', WEDNESDAY = '2026-12-30';
const list = (dayOfWeek: number, name: string, pace = 220) => ({ workouts: [{ dayOfWeek, name, description: '', steps: [{ order: 1, type: 'repeat', repeatCount: 6, repeatSteps: [
  { order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace },
  { order: 2, type: 'recovery', durationType: 'time', durationValue: 90, targetType: 'no_target' },
] }] }] });
const packs = (dow: number, name: string) => ({ group1: list(dow, name), group2: list(dow, name, 230), group3: list(dow, name, 240) });
let n = 0;
const week = (status: string, parsed_workouts: unknown, over: Record<string, unknown> = {}) => {
  const row = { id: `p${++n}`, coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status, parsed_workouts, created_at: `2026-12-24T10:00:0${n}Z`, ...over };
  db.tables.weekly_plans.push(row);
  return row;
};
const version = (state: string, body: unknown, over: Record<string, unknown> = {}) => db.tables.weekly_plan_versions.push({
  id: `v${++n}`, plan_id: 'p1', state, week_start: WEEK, athlete_id: null, version: n, body, source: null, published_at: `2026-12-24T11:00:0${n}Z`, ...over });
const setting = (key: string, value: unknown) => db.tables.app_settings.push({ key, value: JSON.stringify(value) });
const pushText = async (date: string) => {
  const push = await qualityPush(db.client as never, date);
  return push && JSON.stringify(push.copy('he'));
};
const nameOf = async (date: string) => (await qualityNames(db.client as never, [{ id: 'r', athlete_id: 'a', start_time: `${date}T06:00:00`, distance: 9000 }])).get('r') ?? null;
const staffSee = async (date: string) => (await loadQualityWorkout(db.client as never, date))?.name ?? null;

beforeEach(() => {
  n = 0; down = null;
  db = createMemoryDb({
    schema: {
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'created_at', 'parsed_workouts', 'status'],
      weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'published_by', 'publish_at', 'publish_opts', 'created_by', 'created_at', 'source', 'version', 'body'],
      app_settings: ['key', 'value', 'updated_at'],
      day_sessions: ['id', 'session_date', 'title', 'quality', 'published_at'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'distance'],
      workout_deliveries: ['plan_id'],
      activity_plan_matches: ['weekly_plan_id', 'workout_key'],
    },
    fail: (q) => (q.table === down ? { code: '57014', message: 'timeout' } : null),
  });
  (db.client as unknown as { storage: unknown }).storage = { from: () => ({ list: async () => ({ data: [], error: null }) }) };
});

describe('a published week', () => {
  it.each(['pushed', 'partial'])('%s: it decides both', async (status) => {
    week(status, packs(2, 'Hills'));
    expect(await pushText(TUESDAY)).toContain('Hills');
    expect(await nameOf(TUESDAY)).toBe('Hills');
    expect(await pushText(WEDNESDAY)).toBeNull();
  });
  it('a newer draft row beside it changes nothing', async () => {
    week('pushed', packs(2, 'Hills'));
    week('draft', packs(3, 'Secret'));
    expect(await nameOf(TUESDAY)).toBe('Hills');
    expect(await pushText(WEDNESDAY)).toBeNull();
    expect(await staffSee(WEDNESDAY)).toBe('Secret');
  });
});

describe('a week that was never published', () => {
  it('no push and no name; the staff still see it', async () => {
    week('draft', packs(2, 'Secret'));
    expect(await pushText(TUESDAY)).toBeNull();
    expect(await nameOf(TUESDAY)).toBeNull();
    expect(await staffSee(TUESDAY)).toBe('Secret');
  });
  it('its picked days do not count yet, a special day does', async () => {
    week('draft', packs(2, 'Secret'));
    setting('quality_plan_days', { [WEEK]: [2] });
    expect(await pushText(TUESDAY)).toBeNull();
    setting('quality_special_days', [TUESDAY]);
    expect(await pushText(TUESDAY)).not.toBeNull();
    expect(await pushText(TUESDAY)).not.toContain('Secret');
  });
  it('taken back: the same', async () => {
    week('draft', packs(2, 'Hills'));
    version('unpublished', list(2, 'Hills'));
    expect(await nameOf(TUESDAY)).toBeNull();
  });
});

describe('a draft over a published copy', () => {
  it('saved over in the web planner: the copy that was sent', async () => {
    const row = week('pushed', packs(2, 'Hills'));
    await recordLegacyPlanWrite(db.client as never, { weekStart: WEEK, athleteId: null, parsed: row.parsed_workouts as never, status: 'pushed', planId: row.id, kind: 'pwa' });
    Object.assign(row, { status: 'draft', parsed_workouts: packs(3, 'Secret') });
    expect(await pushText(TUESDAY)).toContain('Hills');
    expect(await nameOf(TUESDAY)).toBe('Hills');
    expect(await pushText(WEDNESDAY)).toBeNull();
    expect(await staffSee(WEDNESDAY)).toBe('Secret');
  });
  it("a copy that holds only pack 1's paces still says which day and what name", async () => {
    week('draft', packs(3, 'Secret'));
    version('published', list(2, 'Hills'), { source: { kind: 'pwa' } });
    expect(await nameOf(TUESDAY)).toBe('Hills');
    expect(await pushText(WEDNESDAY)).toBeNull();
  });
  it('sent before copies were kept: its row is all there is, never "no week"', async () => {
    const row = week('draft', packs(2, 'Hills'));
    db.tables.workout_deliveries.push({ plan_id: row.id });
    expect(await pushText(TUESDAY)).toContain('Hills');
  });
});

describe('a failed read is not "no week"', () => {
  it.each(['weekly_plans', 'weekly_plan_versions'])('%s: the push fails, to be tried at the next tick, and the failure is logged for the name', async (table) => {
    week('draft', packs(3, 'Secret'));
    version('published', list(2, 'Hills'));
    down = table;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(pushText(TUESDAY)).rejects.toBeTruthy();
    expect(await nameOf(TUESDAY)).toBeNull();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('[quality-name]'), TUESDAY, expect.anything());
    log.mockRestore();
  });
});

it('many days of one week: its plan is read once', async () => {
  week('pushed', packs(2, 'Hills'));
  await qualityNames(db.client as never, [27, 28, 29, 30].map((d) => ({ id: `r${d}`, athlete_id: 'a', start_time: `2026-12-${d}T06:00:00`, distance: 9000 })));
  expect(db.log.filter((q) => q.table === 'weekly_plans')).toHaveLength(1);
});
