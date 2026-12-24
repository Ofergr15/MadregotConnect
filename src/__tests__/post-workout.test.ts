import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

// The plan rules (scope, week breakdown) and the push copy run for real; only the
// database and the neighbours with their own suites are replaced.
let mem: ReturnType<typeof createMemoryDb>;
const notifyAthlete = vi.fn();
const resolveExecutionVerdict = vi.fn();
const isFeatureEnabled = vi.fn();
const evaluateFeedbackPrompt = vi.fn();

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/push', () => ({ notifyAthlete: (...a: unknown[]) => notifyAthlete(...a) }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ tolerances: {} }) }));
vi.mock('@/lib/pace-band/server', () => ({ paceBandTolerancesForActivities: async (_db: unknown, t: unknown) => t }));
vi.mock('@/lib/plan-execution/resolve', () => ({ resolveExecutionVerdict: (...a: unknown[]) => resolveExecutionVerdict(...a) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: (...a: unknown[]) => isFeatureEnabled(...a) }));
vi.mock('@/lib/feedback/prompts-server', () => ({ evaluateFeedbackPrompt: (...a: unknown[]) => evaluateFeedbackPrompt(...a) }));
vi.mock('@/lib/youth/world', () => ({ youthAthleteIds: async () => ({ ids: new Set<string>(), failed: false }) }));

import { notifyMainWorkoutFeedback, planTargetForDate, postWorkoutPromptUrl } from '@/lib/post-workout';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SUNDAY = '2026-07-12';
const TUESDAY = '2026-07-14';
const SATURDAY = '2026-07-18';

/** A week with one session of `km` on each given day (0 = Sunday). */
const week = (days: Record<number, number>) => ({
  workouts: Object.entries(days).map(([d, km]) => ({
    dayOfWeek: Number(d), name: `Run ${d}`,
    steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: km * 1000, targetType: 'no_target' }],
  })),
});

const addPlan = (days: Record<number, number> | null, over: Record<string, unknown> = {}) => mem.tables.weekly_plans.push({
  coach_id: COACH_ID, athlete_id: null, status: 'pushed', week_start_date: SUNDAY,
  created_at: `2026-07-0${mem.tables.weekly_plans.length + 1}`, parsed_workouts: days && week(days), ...over,
});

let garminId = 100;
/** A Tuesday run unless told otherwise: start 'HH:MM', km, minutes. */
const addRun = (id: string, start: string, km: number | null, minutes: number | null, over: Record<string, unknown> = {}) =>
  mem.tables.athlete_activities.push({
    id, garmin_activity_id: ++garminId, athlete_id: ME, activity_type: 'running',
    start_time: `${TUESDAY}T${start}:00`, distance: km == null ? null : km * 1000,
    duration: minutes == null ? null : minutes * 60, ...over,
  });

const prompt = (dateStr = TUESDAY) => notifyMainWorkoutFeedback({ athleteId: ME, dateStr });
const sent = () => notifyAthlete.mock.calls.map(([c]) => c);
/** The athlete_activities id the one push opened. */
const promptedRun = () => {
  expect(notifyAthlete).toHaveBeenCalledTimes(1);
  return new URL(sent()[0].url, 'https://x.test').searchParams.get('run');
};
const ledger = () => mem.tables.scheduled_notifications;

beforeEach(() => {
  garminId = 100;
  mem = createMemoryDb({
    schema: {
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'status', 'week_start_date', 'created_at', 'parsed_workouts'],
      athletes: ['id', 'is_academy'],
      athlete_activities: ['id', 'garmin_activity_id', 'athlete_id', 'distance', 'activity_type', 'start_time', 'duration'],
      scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'url'],
    },
  });
  mem.tables.athletes.push({ id: ME, is_academy: true });
  notifyAthlete.mockReset().mockResolvedValue(undefined);
  resolveExecutionVerdict.mockReset().mockResolvedValue(null);
  isFeatureEnabled.mockReset().mockResolvedValue(false);
  evaluateFeedbackPrompt.mockReset();
});

describe('planTargetForDate', () => {
  it("returns the day's distance range and type", async () => {
    addPlan({ 2: 12 });
    expect(await planTargetForDate(TUESDAY)).toEqual({ min: 12, max: 12, type: expect.any(String) });
  });

  it('uses the Sunday-Saturday plan week at both ends', async () => {
    addPlan({ 0: 8, 6: 24 });
    expect(await planTargetForDate(SUNDAY)).toMatchObject({ max: 8 });
    expect(await planTargetForDate(SATURDAY)).toMatchObject({ max: 24 });
    expect(await planTargetForDate('2026-07-19')).toBeNull(); // next week, no plan
  });

  it('is null with no plan, with an unparsed plan and on a rest day', async () => {
    expect(await planTargetForDate(TUESDAY)).toBeNull();
    addPlan(null);
    expect(await planTargetForDate(TUESDAY)).toBeNull();
    addPlan({ 0: 8 });
    expect(await planTargetForDate(TUESDAY)).toBeNull();
  });

  it("prefers the athlete's own week, and never reads someone else's", async () => {
    addPlan({ 2: 12 });
    addPlan({ 2: 7 }, { athlete_id: ME });
    addPlan({ 2: 30 }, { athlete_id: OTHER });
    expect(await planTargetForDate(TUESDAY, ME)).toMatchObject({ max: 7 });
    expect(await planTargetForDate(TUESDAY)).toMatchObject({ max: 12 });
  });

  it('goes back to the club week once the athlete has left the academy', async () => {
    mem.tables.athletes[0].is_academy = false;
    addPlan({ 2: 12 });
    addPlan({ 2: 7 }, { athlete_id: ME });
    expect(await planTargetForDate(TUESDAY, ME)).toMatchObject({ max: 12 });
  });

  it('a failed plan read is null for the push, and thrown for a caller that asks', async () => {
    addPlan({ 2: 12 });
    delete (mem.tables as Record<string, unknown>).weekly_plans;
    expect(await planTargetForDate(TUESDAY)).toBeNull();
    await expect(planTargetForDate(TUESDAY, null, { throwOnError: true })).rejects.toMatchObject({ code: 'PGRST205' });
  });

  it('prefers a pushed plan over a newer draft', async () => {
    addPlan({ 2: 12 });
    addPlan({ 2: 20 }, { status: 'draft' });
    expect(await planTargetForDate(TUESDAY)).toMatchObject({ max: 12 });
  });
});

describe('notifyMainWorkoutFeedback', () => {
  it('sends one push for the run and records it in the ledger', async () => {
    addRun('run-a', '06:00', 10.04, 50);
    await prompt();
    expect(sent()).toEqual([expect.objectContaining({
      athleteId: ME, kind: 'post_workout_prompt', category: 'workouts',
      url: '/dashboard/feedback?activity=101&run=run-a', tag: 'post-workout-101',
    })]);
    expect(sent()[0].copy('en').body).toContain('10 km');
    expect(ledger()).toEqual([expect.objectContaining({
      kind: 'post_workout_prompt_ledger', audience_id: ME, status: 'sent',
      url: `#ledger:postWorkoutPrompt:${ME}:${TUESDAY}`,
    })]);
  });

  it('prompts once a day however many syncs run, and again the next day', async () => {
    addRun('run-a', '06:00', 10, 50);
    await prompt();
    addRun('run-b', '18:00', 20, 100);
    await prompt();
    await prompt(`${TUESDAY} 18:00:00`); // a whole timestamp is the same day
    await prompt(`${TUESDAY}T18:00:00`);
    expect(promptedRun()).toBe('run-a');
    addRun('run-c', '', 5, 25, { start_time: '2026-07-15T06:00:00' });
    await prompt('2026-07-15');
    expect(notifyAthlete).toHaveBeenCalledTimes(2);
  });

  it("does nothing without a run that day: other days and other athletes don't count", async () => {
    addRun('yesterday', '', 10, 50, { start_time: '2026-07-13T23:59:00' });
    addRun('tomorrow', '', 10, 50, { start_time: '2026-07-15T00:00:00' });
    addRun('teammate', '06:00', 10, 50, { athlete_id: OTHER });
    await prompt();
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect(ledger()).toEqual([]);
  });

  it('leaves the distance out when the run has none', async () => {
    addRun('treadmill', '06:00', null, 30);
    await prompt();
    expect(sent()[0].copy('en').body).not.toContain('km');
  });

  it('never throws, and a failed push is not recorded so the next sync retries', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    addRun('run-a', '06:00', 10, 50);
    notifyAthlete.mockRejectedValueOnce(new Error('push down'));
    await expect(prompt()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(ledger()).toEqual([]);
    await prompt();
    expect(ledger()).toHaveLength(1);
  });

  describe('which run is the main one', () => {
    it('is the longest when nothing was planned', async () => {
      addRun('short', '06:00', 5, 25);
      addRun('long', '12:00', 14, 70);
      addRun('no-distance', '20:00', null, 30);
      await prompt();
      expect(promptedRun()).toBe('long');
    });

    it('is the one that fits the plan, not an unrelated longer run', async () => {
      addPlan({ 2: 10 });
      addRun('planned', '06:00', 10, 50);
      addRun('longer', '18:00', 16, 90);
      await prompt();
      expect(promptedRun()).toBe('planned');
    });

    it('adds up a session split over recordings and opens its longest part', async () => {
      addPlan({ 2: 14 });
      addRun('evening', '19:00', 9, 50);
      addRun('cooldown', '07:10', 2, 12);
      addRun('main', '06:20', 8, 40);
      addRun('warmup', '06:00', 4, 20);
      await prompt();
      expect(promptedRun()).toBe('main'); // 4 + 8 + 2 = 14, though `evening` is longer
    });

    it('joins runs up to 90 minutes apart, measured from the end of the first', async () => {
      addPlan({ 2: 12 });
      addRun('first', '06:00', 5, 30);
      addRun('second', '08:00', 7, 35); // exactly 90 min after 06:30
      addRun('evening', '20:00', 10, 50);
      await prompt();
      expect(promptedRun()).toBe('second');
    });

    it('keeps runs more than 90 minutes apart as separate sessions', async () => {
      addPlan({ 2: 12 });
      addRun('first', '06:00', 5, 30);
      addRun('second', '08:01', 7, 35);
      addRun('evening', '20:00', 10, 50);
      await prompt();
      expect(promptedRun()).toBe('evening');
    });

    it('measures the gap from the latest end when a short recording sits inside a long one', async () => {
      addPlan({ 2: 30 });
      addRun('main', '06:00', 24, 150); // ends 08:30
      addRun('inside', '06:10', 1, 10); // ends 06:20
      addRun('cooldown', '08:35', 5, 30);
      addRun('evening', '20:00', 27, 160);
      await prompt();
      expect(promptedRun()).toBe('main'); // 24 + 1 + 5 = 30
    });
  });

  describe('the grade in the push', () => {
    beforeEach(() => { addRun('run-a', '06:00', 10, 50); });

    it('leads with the score when the run was graded', async () => {
      resolveExecutionVerdict.mockResolvedValue({ status: 'graded', score: 92, direction: 'on_target' });
      await prompt();
      expect(resolveExecutionVerdict.mock.calls[0][1]).toBe('run-a');
      expect(sent()[0].copy('en').title).toContain('92%');
    });

    it.each([
      ['not graded', { status: 'unmatched', score: 92, direction: 'on_target' }],
      ['no score', { status: 'graded', score: null, direction: 'on_target' }],
      ['unknown direction', { status: 'graded', score: 92, direction: 'unknown' }],
    ])('sends the plain prompt: %s', async (_name, verdict) => {
      resolveExecutionVerdict.mockResolvedValue(verdict);
      await prompt();
      expect(sent()[0].copy('en').title).not.toContain('%');
    });

    it('sends the plain prompt when grading throws', async () => {
      resolveExecutionVerdict.mockRejectedValue(new Error('no table'));
      await prompt();
      expect(sent()[0].copy('en').title).not.toContain('%');
      expect(ledger()).toHaveLength(1);
    });
  });

  describe('with feedback_pain on', () => {
    beforeEach(() => {
      isFeatureEnabled.mockResolvedValue(true);
      addRun('run-a', '06:00', 18.26, 95);
    });

    it('asks the rule set about the main run and pushes when it says so', async () => {
      evaluateFeedbackPrompt.mockResolvedValue({ push: true });
      await prompt();
      expect(isFeatureEnabled).toHaveBeenCalledWith('feedback_pain', ME, mem.client);
      expect(evaluateFeedbackPrompt).toHaveBeenCalledWith(mem.client, {
        athleteId: ME, activityId: '101', dateStr: TUESDAY, distanceKm: 18.3,
      });
      expect(promptedRun()).toBe('run-a');
    });

    it.each([['a quiet card', { push: false }], ['no decision', null]])('sends and records nothing: %s', async (_name, decision) => {
      evaluateFeedbackPrompt.mockResolvedValue(decision);
      await prompt();
      expect(notifyAthlete).not.toHaveBeenCalled();
      expect(ledger()).toEqual([]);
    });
  });
});

describe('postWorkoutPromptUrl', () => {
  it('carries both ids, escaped', () => {
    expect(postWorkoutPromptUrl(-42, 'u-1')).toBe('/dashboard/feedback?activity=-42&run=u-1');
    expect(postWorkoutPromptUrl('a&b', 'c=d')).toBe('/dashboard/feedback?activity=a%26b&run=c%3Dd');
  });

  it('drops a missing or non-string uuid and survives a missing Garmin id', () => {
    for (const bad of [null, undefined, '', 7]) expect(postWorkoutPromptUrl(5, bad)).toBe('/dashboard/feedback?activity=5');
    expect(postWorkoutPromptUrl(null, 'u-1')).toBe('/dashboard/feedback?activity=&run=u-1');
  });
});
