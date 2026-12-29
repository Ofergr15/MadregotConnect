import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

// The plan rules (scope, week breakdown) and the push copy run for real; only the
// database and the neighbours with their own suites are replaced.
let mem: ReturnType<typeof createMemoryDb>;
const notifyAthlete = vi.fn();
const resolveExecutionVerdict = vi.fn();
const runPageScore = vi.fn();
const isFeatureEnabled = vi.fn();
const evaluateFeedbackPrompt = vi.fn();

// Every week here follows the no-club-week rule (lib/plans/club-week-from.ts).
vi.mock('@/lib/plans/club-week-from', () => ({ CLUB_WEEK_RULE_FROM: '2000-01-02' }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/push', () => ({ notifyAthlete: (...a: unknown[]) => notifyAthlete(...a) }));
vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({ tolerances: {} }) }));
vi.mock('@/lib/pace-band/server', () => ({ paceBandTolerancesForActivities: async (_db: unknown, t: unknown) => t }));
vi.mock('@/lib/plan-execution/resolve', () => ({ resolveExecutionVerdict: (...a: unknown[]) => resolveExecutionVerdict(...a) }));
vi.mock('@/lib/plan-execution/run-page-score', () => ({ runPageScore: (...a: unknown[]) => runPageScore(...a) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: (...a: unknown[]) => isFeatureEnabled(...a), featureKnown: async (...a: unknown[]) => !!(await isFeatureEnabled(...a)) }));
vi.mock('@/lib/feedback/prompts-server', () => ({ evaluateFeedbackPrompt: (...a: unknown[]) => evaluateFeedbackPrompt(...a) }));
vi.mock('@/lib/youth/world', () => ({ youthAthleteIds: async () => ({ ids: new Set<string>(), failed: false }) }));

import { waitingFor } from '@/lib/notifications/history';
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
      weekly_plan_versions: ['id', 'plan_id', 'state', 'week_start', 'athlete_id', 'published_at', 'source'],
      athletes: ['id', 'is_academy', 'group_id'],
      athlete_activities: ['id', 'garmin_activity_id', 'strava_activity_id', 'athlete_id', 'distance', 'activity_type', 'start_time', 'duration'],
      feed_items: ['id', 'activity_id', 'author_athlete_id', 'visibility', 'deleted_at'],
      feedback_prompts: ['athlete_id', 'activity_id', 'pushed', 'answered_at', 'dismissed_at'],
      scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'body_en', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'url'],
    },
    unique: { scheduled_notifications: [['id']] },
  });
  mem.tables.athletes.push({ id: ME, is_academy: true, group_id: 'g' });
  notifyAthlete.mockReset().mockResolvedValue(undefined);
  resolveExecutionVerdict.mockReset().mockResolvedValue(null);
  runPageScore.mockReset().mockResolvedValue({ score: 92, direction: 'on_target' });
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

  it("shown to a person, an own week that was taken back is not the plan: the club's is, or none with no pack; not read is an error", async () => {
    mem.tables.athletes[0].group_id = 'g';
    addPlan({ 2: 12 }, { id: 'club' });
    addPlan({ 2: 7 }, { id: 'own', athlete_id: ME, status: 'draft' });
    mem.tables.weekly_plan_versions.push({ id: 'v', plan_id: 'own', state: 'unpublished', week_start: SUNDAY, athlete_id: ME, published_at: '2026-07-02T00:00:00Z', source: null });
    const shown = () => planTargetForDate(TUESDAY, ME, { throwOnError: true });
    expect(await shown()).toMatchObject({ max: 12 });
    mem.tables.athletes[0].group_id = null;
    expect(await shown()).toBeNull();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    delete (mem.tables as Record<string, unknown>).weekly_plan_versions;
    await expect(shown()).rejects.toMatchObject({ name: 'PlanNotRead' });
  });

  it("the club's week is not measured by for a trainee with no pack, or when their pack was not read", async () => {
    addPlan({ 2: 12 });
    expect(await planTargetForDate(TUESDAY, ME)).toMatchObject({ max: 12 });
    mem.tables.athletes[0].group_id = null;
    expect(await planTargetForDate(TUESDAY, ME)).toBeNull();
    mem.tables.athletes[0].group_id = 'g';
    delete (mem.tables as Record<string, unknown>).athletes;
    expect(await planTargetForDate(TUESDAY, ME)).toBeNull();
    await expect(planTargetForDate(TUESDAY, ME, { throwOnError: true })).rejects.toBeTruthy();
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

  it('asks once when two syncs come at one moment, also once each day', async () => {
    addRun('run-a', '06:00', 10, 50);
    await Promise.all([prompt(), prompt()]);
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(ledger()).toHaveLength(1);
  });

  it('does not ask when the row of the day could not be written', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    addRun('run-a', '06:00', 10, 50);
    const from = mem.client.from.bind(mem.client);
    const down = vi.spyOn(mem.client, 'from').mockImplementation(((t: string) => {
      const q = from(t);
      if (t === 'scheduled_notifications') q.insert = (() => Promise.resolve({ error: { code: '57014', message: 'timeout' } })) as never;
      return q;
    }) as never);
    await prompt();
    expect(notifyAthlete).not.toHaveBeenCalled();
    down.mockRestore();
    await prompt();
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  describe('a runner who is asked, and the row of the day', () => {
    const DOWN = { code: '57014', message: 'timeout' };
    /** The answers of the next writes of the row, in order; `through` = it is written. Then as always. */
    const writes = (answers: Array<'through' | 'lost' | 'fails'>) => {
      const from = mem.client.from.bind(mem.client);
      const tried: string[] = [];
      vi.spyOn(mem.client, 'from').mockImplementation(((t: string) => {
        const q = from(t);
        if (t !== 'scheduled_notifications') return q;
        const insert = q.insert.bind(q);
        q.insert = ((r: object) => {
          const how = answers[tried.length] ?? 'through';
          tried.push(how);
          if (how === 'through') return insert(r);
          // 'lost': it was written, and the answer never came.
          return how === 'fails' ? Promise.resolve({ error: DOWN }) : Promise.resolve(insert(r)).then(() => ({ error: DOWN }));
        }) as never;
        return q;
      }) as never);
      return tried;
    };
    const card = { athlete_id: ME, activity_id: '100', pushed: true, answered_at: null, dismissed_at: null };
    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      isFeatureEnabled.mockImplementation(async (k: string) => k === 'feedback_pain');
      // As the real one: it saves the run's row, which the card in the feed and the week is drawn from.
      evaluateFeedbackPrompt.mockImplementation(async () => {
        if (mem.tables.feedback_prompts.length) return null;
        mem.tables.feedback_prompts.push({ ...card });
        return { push: true };
      });
      addRun('run-a', '06:00', 10, 50);
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it('not written the first time, written the second: asked once', async () => {
      const tried = writes(['fails']);
      await prompt();
      await prompt();
      expect(tried).toEqual(['fails', 'through']);
      expect(notifyAthlete).toHaveBeenCalledTimes(1);
      expect(ledger()).toHaveLength(1);
    });
    it('written, but the answer was lost: the second try finds it there and stops', async () => {
      const tried = writes(['lost']);
      await prompt();
      expect(tried).toEqual(['lost', 'through']);
      expect(notifyAthlete).not.toHaveBeenCalled();
      expect(ledger()).toHaveLength(1);
      expect(mem.tables.feedback_prompts).toEqual([card]);
    });
    it('another sync has it: one try, no push', async () => {
      await prompt();
      mem.tables.feedback_prompts.length = 0;
      const [row] = ledger();
      Object.assign(row, { url: '#ledger:not seen by the first read' });
      const tried = writes([]);
      await prompt();
      expect(tried).toEqual(['through']);
      expect(notifyAthlete).toHaveBeenCalledTimes(1);
    });
    it.each(['neither try is written', 'the push failed'])('%s: no push, no row of the day, and the card stays', async (what) => {
      const tried = writes(what === 'the push failed' ? [] : ['fails', 'fails']);
      if (what === 'the push failed') notifyAthlete.mockRejectedValueOnce(new Error('push down'));
      await prompt();
      expect(tried).toHaveLength(what === 'the push failed' ? 1 : 2);
      expect(ledger()).toEqual([]);
      expect(mem.tables.feedback_prompts).toEqual([card]);
    });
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

  it('a push that threw after something left is recorded: the next sync does not send again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    addRun('run-a', '06:00', 10, 50);
    notifyAthlete.mockImplementationOnce(async (o: { onStart: () => void }) => { o.onStart(); throw new Error('down'); });
    await prompt();
    await prompt();
    warn.mockRestore();
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(ledger()).toHaveLength(1);
  });

  describe('the question in the words', () => {
    const QUESTION = /איך היה|ספרו לנו|how did it go|tell us|\bnote\b/i;
    const graded = { status: 'graded', score: 92, direction: 'on_target' };
    const said = () => (['he', 'en'] as const).map((l) => { const c = sent()[0].copy(l); return `${c.title} ${c.body}`; });

    it.each([['with a score', graded, 10], ['no score', null, 10], ['no score and no distance', null, null]] as const)(
      'is not asked of a runner whose app shows none: %s', async (_name, verdict, km) => {
        resolveExecutionVerdict.mockResolvedValue(verdict);
        addRun('run-a', '06:00', km, 50);
        await prompt();
        for (const words of said()) expect(words).not.toMatch(QUESTION);
        expect(sent()[0].copy('he').body).not.toBe('');
        if (km) expect(sent()[0].copy('he').body).toContain('10 ק״מ');
      });

    it('is asked when the app does', async () => {
      isFeatureEnabled.mockImplementation(async (k: string) => k === 'feedback_pain');
      evaluateFeedbackPrompt.mockResolvedValue({ push: true });
      addRun('run-a', '06:00', 10, 50);
      await prompt();
      for (const words of said()) expect(words).toMatch(QUESTION);
    });
  });

  describe('what the push opens', () => {
    const OLD = '/dashboard/feedback?activity=101&run=run-a';
    const addItem = (over: Record<string, unknown> = {}) => mem.tables.feed_items.push({
      id: 'item-a', activity_id: 'run-a', author_athlete_id: ME, visibility: 'club', deleted_at: null, ...over,
    });

    it.each(['club', 'private'])('is the run itself when nothing is asked: a %s run', async (visibility) => {
      addRun('run-a', '06:00', 10, 50);
      addItem({ visibility });
      addItem({ id: 'item-b', activity_id: 'run-b' });
      await prompt();
      expect(sent()).toEqual([expect.objectContaining({ url: '/feed?item=item-a', tag: 'post-workout-101' })]);
    });

    it('leaves an inbox row that is not read as a question', async () => {
      addRun('run-a', '06:00', 10, 50);
      addItem();
      await prompt();
      const row = { id: 'n1', kind: 'post_workout_prompt', url: sent()[0].url as string, title: 't', body: 'b', sentAt: `${TUESDAY}T08:00:00Z`, unread: true };
      const now = Date.parse(`${TUESDAY}T09:00:00Z`);
      expect(waitingFor([row], now).prompt).toBeNull();
      expect(waitingFor([{ ...row, url: OLD }], now).prompt).not.toBeNull(); // the row is one otherwise
    });

    it.each<[string, () => void]>([
      ['has no feed item', () => { addRun('run-a', '06:00', 10, 50); }],
      ['was taken out of the feed', () => { addRun('run-a', '06:00', 10, 50); addItem({ deleted_at: '2026-07-14T08:00:00Z' }); }],
      ['has no distance', () => { addRun('run-a', '06:00', null, 50); addItem(); }],
      ['is not a run', () => { addRun('run-a', '06:00', 10, 50, { activity_type: 'cycling' }); addItem(); }],
    ])('stays the old link when the run %s', async (_name, arrange) => {
      arrange();
      await prompt();
      expect(sent()).toEqual([expect.objectContaining({ url: OLD })]);
    });

    it('stays the old link, and is still sent, when the feed cannot be read', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      addRun('run-a', '06:00', 10, 50);
      delete (mem.tables as Record<string, unknown>).feed_items;
      await prompt();
      warn.mockRestore();
      expect(sent()).toEqual([expect.objectContaining({ url: OLD })]);
      expect(ledger()).toHaveLength(1);
    });

    it('stays the feedback link for a runner who is asked', async () => {
      isFeatureEnabled.mockImplementation(async (k: string) => k === 'feedback_pain');
      evaluateFeedbackPrompt.mockResolvedValue({ push: true });
      addRun('run-a', '06:00', 10, 50);
      addItem();
      await prompt();
      expect(sent()).toEqual([expect.objectContaining({ url: OLD })]);
    });
  });

  // No feed items here on purpose: the old link carries the run's id, which is what these check.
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

    it('parts missing in a plan with no repeats: one push as before, with the words of the website', async () => {
      resolveExecutionVerdict.mockResolvedValue({ status: 'graded', score: 61, direction: 'incomplete' });
      const said: Array<{ title: string; body: string }> = [];
      for (const over of [{}, { partsNotReps: true }]) {
        notifyAthlete.mockClear(); ledger().length = 0; mem.tables.athlete_activities.length = 0;
        runPageScore.mockResolvedValue({ score: 61, direction: 'incomplete', ...over });
        addRun('run-a', '06:00', 10, 50);
        await prompt(); await prompt();
        expect(notifyAthlete).toHaveBeenCalledTimes(1);
        said.push(sent()[0].copy('he'));
      }
      expect(said[0].body).toContain('חסרות חזרות');
      expect(said[1]).toEqual({ ...said[0], body: said[0].body.replace('חסרות חזרות', 'לא הושלמו כל חלקי האימון') });
    });
    it("says the page's number, not the one graded here", async () => {
      resolveExecutionVerdict.mockResolvedValue({ status: 'graded', score: 92, direction: 'on_target' });
      runPageScore.mockResolvedValue({ score: 81, direction: 'too_slow' });
      await prompt();
      expect(runPageScore).toHaveBeenCalledWith(mem.client, 'run-a');
      expect(sent()[0].copy('en').title).toContain('81%');
    });

    it.each([
      ['the page shows no score', () => runPageScore.mockResolvedValue(null)],
      ["the page's score cannot be read", () => runPageScore.mockRejectedValue(new Error('down'))],
    ])('sends the plain prompt, once, when %s', async (_name, arrange) => {
      resolveExecutionVerdict.mockResolvedValue({ status: 'graded', score: 92, direction: 'on_target' });
      arrange();
      await prompt();
      expect(sent()).toHaveLength(1);
      expect(sent()[0].copy('en').title).not.toContain('%');
      expect(sent()[0].copy('he').title).not.toContain('%');
    });

    it('sends the plain prompt when grading throws', async () => {
      resolveExecutionVerdict.mockRejectedValue(new Error('no table'));
      await prompt();
      expect(sent()[0].copy('en').title).not.toContain('%');
      expect(ledger()).toHaveLength(1);
    });
  });

  it('a grade that never comes: asked once without it, after ten seconds', async () => {
    addRun('run-a', `${TUESDAY}T06:00:00`, 10, 50);
    resolveExecutionVerdict.mockReturnValue(new Promise(() => {}));
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const asking = prompt();
      await vi.waitFor(() => expect(resolveExecutionVerdict).toHaveBeenCalled());
      expect(sent()).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(10_000);
      await asking;
      expect(sent()).toHaveLength(1);
      expect(ledger()).toHaveLength(1);
    } finally { vi.useRealTimers(); quiet.mockRestore(); }
  });

  describe('with feedback_pain on', () => {
    beforeEach(() => {
      isFeatureEnabled.mockImplementation(async (k: string) => k === 'feedback_pain');
      addRun('run-a', '06:00', 18.26, 95);
    });

    it('asks the rule set about the main run and pushes when it says so', async () => {
      evaluateFeedbackPrompt.mockResolvedValue({ push: true });
      await prompt();
      expect(isFeatureEnabled).toHaveBeenCalledWith('feedback_pain', ME, mem.client);
      expect(evaluateFeedbackPrompt).toHaveBeenCalledWith(mem.client, {
        athleteId: ME, activityId: '101', runId: 'run-a', dateStr: TUESDAY, distanceKm: 18.3,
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
