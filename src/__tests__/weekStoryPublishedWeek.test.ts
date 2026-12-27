import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb } from './helpers/memory-db';

/** The weekly story's quality part goes by the PUBLISHED club week; the staff's session screen is as it was. Synthetic data only. */
let db: ReturnType<typeof createMemoryDb>;
let down: string | null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/pending-athletes', async (orig) => ({ ...(await orig<object>()), pendingAthleteIds: async () => new Set() }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => ({ ids: new Set(), failed: false }) }));
const { loadWeekStory, recordOf } = await import('@/lib/week-story/server');
const { newRecordCopy } = await import('@/lib/notifications/copy');
const { newRecordUrl } = await import('@/lib/prs/new-record-alert');
const { loadQualitySession } = await import('@/lib/quality-session/server');

const WEEK = '2026-12-13', TUESDAY = '2026-12-15';
const list = (pace: number, dayOfWeek = 2) => ({ workouts: [{ dayOfWeek, name: 'Hills', description: '', steps: [{ order: 1, type: 'repeat', repeatCount: 6, repeatSteps: [
  { order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace },
  { order: 2, type: 'recovery', durationType: 'time', durationValue: 90, targetType: 'no_target' },
] }] }] });
const packs = (pace: number, dow = 2) => ({ group1: list(pace, dow), group2: list(pace + 10, dow), group3: list(pace + 20, dow) });
let n = 0;
const week = (status: string, parsed_workouts: unknown) => {
  const row = { id: `p${++n}`, coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status, parsed_workouts, created_at: `2026-12-12T10:00:0${n}Z` };
  db.tables.weekly_plans.push(row);
  return row;
};
const sent = (body: unknown, source: unknown = null) => db.tables.weekly_plan_versions.push({ id: `v${++n}`, state: 'published', week_start: WEEK, athlete_id: null, version: n, body, source });
const lap = (distance: number, duration: number, wktStepIndex: number, intensityType: string) => ({ distance, duration, averagePace: null, averageHR: null, maxHR: null, wktStepIndex, intensityType });
const laps = [lap(2000, 660, 0, 'WARMUP'), ...Array.from({ length: 6 }, (_, i) => [lap(1000, 225, 2 * i + 1, 'INTERVAL'), lap(200, 90, 2 * i + 2, 'RECOVERY')]).flat(), lap(1000, 330, 20, 'COOLDOWN')];
const story = async (who = 'r1') => {
  const s = await loadWeekStory(db.client as never, who, '2026-12-19', 13);
  expect(s?.numbers.runs).toBe(1);
  return s!.quality;
};

beforeEach(() => {
  n = 0; down = null;
  db = createMemoryDb({
    schema: {
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'created_at', 'parsed_workouts', 'status'],
      weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source', 'version', 'body'],
      workout_deliveries: ['plan_id'], activity_plan_matches: ['weekly_plan_id', 'workout_key'],
      app_settings: ['key', 'value', 'updated_at'], groups: ['id', 'name'],
      athletes: ['id', 'coach_id', 'name', 'group_id', 'is_academy', 'notification_prefs', 'approved_at', 'created_at', 'status', 'approved'],
      athlete_activities: ['id', 'athlete_id', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'average_hr', 'laps', 'activity_type', 'activity_name', 'source', 'elevation_gain', 'has_gps', 'splits', 'is_race'],
      workout_attendance: ['athlete_id', 'group_label', 'week_start_date', 'day_of_week', 'attending'],
      scheduled_notifications: ['url', 'title_he', 'body_he', 'last_sent_at', 'audience_id', 'kind'],
    },
    fail: (q) => (q.table === down ? { code: '57014', message: 'timeout' } : null),
  });
  (db.client as unknown as { storage: unknown }).storage = { from: () => ({ list: async () => ({ data: [], error: null }) }) };
  db.tables.groups.push({ id: 'g1', name: 'Group 1' }, { id: 'g2', name: 'Group 2' });
  for (const [id, group_id] of [['r1', 'g1'], ['r2', 'g2']]) {
    db.tables.athletes.push({ id, coach_id: COACH_ID, name: `Runner ${id}`, group_id, is_academy: false, notification_prefs: {}, created_at: '2025-01-01T00:00:00Z', status: 'active' });
    db.tables.athlete_activities.push({ id: `a-${id}`, athlete_id: id, start_time: `${TUESDAY}T06:00:00+00:00`, distance: 10_200, duration: 2880, laps, activity_type: 'running', source: 'garmin' });
  }
  vi.spyOn(console, 'warn').mockClear().mockImplementation(() => {});
});

describe('a new record in the story', () => {
  const ME = '00000000-0000-4000-8000-0000000000aa', RUN = '00000000-0000-4000-8000-000000000001';
  const row = (locale: 'he' | 'en', distancesHe: string[], distancesEn: string[], time: string, gainSec: number) => {
    const c = newRecordCopy(locale, { distancesHe, distancesEn, time, gainSec });
    return { url: newRecordUrl(ME, { bucket: '10k', activityId: RUN }), title_he: c.title, body_he: c.body };
  };
  it.each(['he', 'en'] as const)('the time is the record, never how much faster it was (%s)', (locale) => {
    const one = (time: string, gain: number) => recordOf(row(locale, ['10 ק״מ'], ['10K'], time, gain));
    expect(one('45:30', 65)).toEqual({ bucket: '10k', activityId: RUN, label: '10 ק״מ', seconds: 2730 });
    expect(one('45:30', 25)!.seconds).toBe(2730);
    expect(one('1:45:30', 65)!.seconds).toBe(6330);
    // Two in one run: no time is said, so none is shown.
    expect(recordOf(row(locale, ['5 ק״מ', '10 ק״מ'], ['5K', '10K'], '20:00', 65))!.seconds).toBeNull();
    // No title: not known, and not the body's.
    expect(recordOf({ ...row(locale, ['10 ק״מ'], ['10K'], '45:30', 65), title_he: null })!.seconds).toBeNull();
  });
  it('the week shows it', async () => {
    db.tables.scheduled_notifications.push({ ...row('he', ['10 ק״מ'], ['10K'], '45:30', 65), audience_id: 'r1', kind: 'record', last_sent_at: `${TUESDAY}T08:00:00+00:00` });
    const s = await loadWeekStory(db.client as never, 'r1', '2026-12-19', 13);
    expect(s!.numbers.records).toEqual([{ label: '10 ק״מ', seconds: 2730, previous: null }]);
  });
});

describe('the quality part of the weekly story', () => {
  it('a published week: its targets, each pack its own', async () => {
    week('pushed', packs(220));
    expect((await story())?.target).toEqual(Array(6).fill(220));
    expect((await story('r2'))?.target).toEqual(Array(6).fill(230));
  });
  it("stored as one list with every pack's pace: each pack its own target", async () => {
    const one = list(220);
    Object.assign(one.workouts[0].steps[0].repeatSteps[0], { group2Pace: { min: 230, max: 230 }, group3Pace: { min: 240, max: 240 } });
    week('pushed', one);
    expect((await story())?.target).toEqual(Array(6).fill(220));
    expect((await story('r2'))?.target).toEqual(Array(6).fill(230));
    expect((await loadQualitySession(db.client as never, TUESDAY)).plan[3]?.[0].pace).toBe(240);
  });
  it.each([['{ workouts }', list(220)], ['a bare list', list(220).workouts]])('one pace for everybody, %s: every pack has it', async (_as, one) => {
    week('pushed', one);
    expect((await story())?.target).toEqual(Array(6).fill(220));
    expect((await story('r2'))?.target).toEqual(Array(6).fill(220));
  });
  it('a draft alone: no quality part; the staff still see it', async () => {
    week('draft', packs(200));
    expect(await story()).toBeNull();
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining('week-story.quality')); // read, and not published
    const staff = await loadQualitySession(db.client as never, TUESDAY);
    expect(staff.workout?.name).toBe('Hills');
    expect(staff.plan[1]?.[0].pace).toBe(200);
  });
  it('a draft row beside the published one: the published targets', async () => {
    week('pushed', packs(220));
    week('draft', packs(200));
    expect((await story())?.target).toEqual(Array(6).fill(220));
    expect((await loadQualitySession(db.client as never, TUESDAY)).plan[1]?.[0].pace).toBe(200);
  });
  it('a draft saved over it: the copy that was sent', async () => {
    week('draft', packs(200));
    const body = list(220);
    Object.assign(body.workouts[0].steps[0].repeatSteps[0], { group2Pace: { min: 230, max: 230 }, group3Pace: { min: 240, max: 240 } });
    sent(body, { kind: 'pwa' });
    expect((await story())?.target).toEqual(Array(6).fill(220));
    expect((await story('r2'))?.target).toEqual(Array(6).fill(230));
  });
  it("a copy that holds only pack 1's paces gives them to pack 1 alone", async () => {
    week('draft', packs(200));
    sent(list(220), { kind: 'pwa' });
    expect((await story())?.target).toEqual(Array(6).fill(220));
    expect(await story('r2')).toBeNull();
  });
  it('picked days of a draft do not count', async () => {
    week('draft', packs(200));
    db.tables.app_settings.push({ key: 'quality_plan_days', value: JSON.stringify({ [WEEK]: [2] }) });
    expect(await story()).toBeNull();
    const s = await loadQualitySession(db.client as never, TUESDAY, { published: true });
    expect([s.workout, s.plan]).toEqual([null, {}]);
  });
  it.each(['weekly_plans', 'weekly_plan_versions'])('%s not read: left out and logged, never the draft', async (table) => {
    week('draft', packs(200));
    sent(list(220));
    down = table;
    expect(await story()).toBeNull();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('week-story.quality'));
    await expect(loadQualitySession(db.client as never, TUESDAY, { published: true })).rejects.toBeTruthy();
  });
});
