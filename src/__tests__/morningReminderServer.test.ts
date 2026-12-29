import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { failingReads, filtersBy } from './helpers/failing-reads';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * dispatchMorningReminders — the cron tick's morning push (trainee-experience-v2 screen 9).
 *
 * What only the server can get wrong: reading the trainee's OWN plan row (never another
 * trainee's), the ledger (a second tick sends nothing), the watch, today's runs, and the
 * night it fetches when the sweep has not reached it — and staying quiet on a rest day,
 * after a run, when 'workouts' is muted, or when the reminder was never switched on.
 */

const TODAY = '2026-10-13';           // a Tuesday
const WEEK = '2026-10-11';
const SIX_AM = '2026-10-13T03:00:00Z'; // 06:00 in Israel (IDT, +03:00)
const day = (offset: number) => {
  const d = new Date(`${TODAY}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

// Null as shipped; the last block turns it on.
const start = vi.hoisted(() => ({ from: null as string | null, shown: null as string | null }));
vi.mock('@/lib/plans/second-workout-from', () => ({
  get SECOND_WORKOUT_FROM() { return start.from; }, SECOND_WORKOUT_SET_ON: null, get SECOND_WORKOUT_SHOWN_FROM() { return start.shown; }, SECOND_WORKOUT_SHOWN_SET_ON: null,
}));
const notifyAthlete = vi.fn(async (_opts: any) => {});
let subscriptions = 1;
/** Writes of this kind to the ledger's table fail. */
let ledgerDown: null | 'insert' | 'update' = null;
// Who has no device, whether the device read fails, and every device read asked (Sentry WEB-6).
let noDevice = new Set<string>();
let devicesFail = false;
const deviceReads: string[][] = [];
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: any) => { await notifyAthlete(o); return { subscriptions, delivered: subscriptions }; },
  subscriptionsForAthletes: async (ids: string[]) => {
    deviceReads.push(ids);
    if (devicesFail) throw new Error('push_subscriptions down');
    return ids.filter((id) => !noDevice.has(id)).flatMap((id) => Array.from({ length: subscriptions }, () => ({ athlete_id: id })));
  },
}));
const fetchNight = vi.fn(async (..._a: unknown[]) => null as null | { sleep_seconds: number | null; resting_hr: number | null });
vi.mock('@/lib/wellness/sweep', () => ({ fetchNight: (...a: unknown[]) => fetchNight(...a) }));

const { dispatchMorningReminders, LEDGER_KIND, ranBefore, reminderTag, saysBody } = await import('@/lib/academy/morning-reminder-server');

const { clearYouthCache } = await import('@/lib/youth/world');

const SHAHAR = uid();
const DANA = uid();
const GROUP = uid();

const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'coach_id', 'name', 'role', 'status', 'group_id', 'is_academy', 'notification_prefs', 'garmin_auth', 'is_youth'],
  groups: ['id', 'name', 'coach_id', 'pace_profile'],
  athlete_pack_history: ['athlete_id', 'group_id', 'from_date', 'created_at'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
  // The traces of a send (given-plan.ts).
  weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'state', 'published_at', 'source'],
  activity_plan_matches: ['id', 'weekly_plan_id', 'workout_key'],
  app_settings: ['key', 'value'],
  workout_deliveries: ['id', 'athlete_id', 'workout_date', 'status', 'plan_id', 'workout_key', 'workout_data', 'created_at', 'provider', 'superseded_at', 'device_confirmed_at'],
  scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'body_en', 'title_en', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'url'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type', 'distance', 'duration', 'moving_duration', 'average_hr', 'max_hr', 'laps', 'splits', 'source'],
  athlete_wellness: ['athlete_id', 'date', 'sleep_seconds', 'resting_hr', 'fetched_at'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
  academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
};

const pace = (sec: number) => ({ targetType: 'pace', targetPaceMinPerKm: sec, targetPaceMaxPerKm: sec });
const run = (order: number, type: string, metres: number, sec: number) => ({ order, type, durationType: 'distance', durationValue: metres, ...pace(sec) });
const reps = (order: number, count: number, metres: number, sec: number) => ({
  order, type: 'interval', durationType: 'distance', targetType: 'no_target', repeatCount: count,
  repeatSteps: [
    { order: 1, type: 'interval', durationType: 'distance', durationValue: metres, ...pace(sec) },
    { order: 2, type: 'recovery', durationType: 'time', durationValue: 120, targetType: 'no_target' },
  ],
});
const FIVE_BY_ONE = { dayOfWeek: 2, name: 'חזרות', steps: [run(1, 'warmup', 2000, 340), reps(2, 5, 1000, 245), run(3, 'cooldown', 2000, 340)] };
const EASY = { dayOfWeek: 2, name: 'ריצה קלה', steps: [run(1, 'run', 12000, 360)] };

let db: ReturnType<typeof createMemoryDb>;

function plan(athleteId: string | null, workouts: unknown[], opts: { status?: string; manual?: boolean; version?: string } = {}) {
  const id = uid();
  db.tables.weekly_plans.push({
    id, coach_id: COACH_ID, athlete_id: athleteId, week_start_date: WEEK,
    parsed_workouts: { workouts, ...(opts.manual ? { manual: true } : {}) }, status: opts.status ?? 'pushed', created_at: '2026-10-10T10:00:00Z',
  });
  if (opts.version) {
    db.tables.weekly_plan_versions.push({ id: uid(), week_start: WEEK, athlete_id: athleteId, plan_id: id, state: opts.version, published_at: '2026-10-10T10:00:00Z', source: null });
  }
  return id;
}

const ON = { morningReminder: { enabled: true, time: '06:00' } };

function seed(opts: { prefs?: unknown; maxRows?: number } = {}) {
  db = createMemoryDb({ maxRows: opts.maxRows, schema: SCHEMA, defaults: { scheduled_notifications: () => ({ id: uid() }) }, unique: { scheduled_notifications: [['id']] }, fail: (q) => (ledgerDown && q.table === 'scheduled_notifications' && q.op === ledgerDown ? { code: '57014', message: 'timeout' } : null) });
  // No boards were drawn: a draft with no images is not a sent week (given-plan.ts).
  Object.assign(db.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } });
  db.tables.groups.push(...[[uid(), 'A', 'SUB 2:30'], [GROUP, 'Group B 2:30-2:45', 'SUB 2:35'], [uid(), 'C', 'SUB 2:45']].map(([id, name, marathonGoal]) => ({ id, name, coach_id: COACH_ID, pace_profile: { marathonGoal } })));
  db.tables.athletes.push(
    { id: SHAHAR, coach_id: COACH_ID, name: 'Shahar', role: 'runner', status: 'active', group_id: GROUP, is_academy: true, notification_prefs: 'prefs' in opts ? opts.prefs : ON, garmin_auth: null },
    { id: DANA, coach_id: COACH_ID, name: 'Dana', role: 'runner', status: 'active', group_id: GROUP, is_academy: true, notification_prefs: null, garmin_auth: null },
  );
  db.tables.academy_tests.push({ id: uid(), athlete_id: SHAHAR, test_date: '2026-09-16', protocol: '30min', duration_sec: 1800, distance_m: 7143, excluded_reason: null, status: 'approved' });
  // 29 mornings 46–50, so this morning's 51 reads "קצת גבוה".
  for (let i = 1; i <= 29; i += 1) {
    db.tables.athlete_wellness.push({ athlete_id: SHAHAR, date: day(-i), sleep_seconds: 26000, resting_hr: 46 + (i % 5) });
  }
  db.tables.workout_deliveries.push({ athlete_id: SHAHAR, workout_date: TODAY, status: 'success' });
}

beforeEach(() => {
  ledgerDown = null;
  noDevice = new Set();
  devicesFail = false;
  deviceReads.length = 0;
  notifyAthlete.mockClear();
  fetchNight.mockReset();
  fetchNight.mockResolvedValue(null);
});

describe('dispatchMorningReminders', () => {
  it('the reminder is on but no device can receive a push: skipped as noSubscription, not sent, no ledger (issue 22)', async () => {
    seed();
    plan(SHAHAR, [FIVE_BY_ONE]);
    subscriptions = 0;
    try {
      const r = await dispatchMorningReminders(db.client as never, SIX_AM);
      expect(r.sent).toBe(0);
      expect(r.skipped.noSubscription).toBe(1);
      expect(notifyAthlete).not.toHaveBeenCalled();
      expect(db.tables.scheduled_notifications.filter(n => n.kind === LEDGER_KIND)).toHaveLength(0);
    } finally {
      subscriptions = 1;
    }
  });

  it.each(['scheduled_notifications', 'workout_deliveries', 'athlete_activities'])('%s not read: nothing is sent, and the next tick sends it', async (table) => {
    seed();
    plan(SHAHAR, [FIVE_BY_ONE]);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = failingReads(db.client, (t, c) => t === table && c[0][0] === 'select');
    const r = await dispatchMorningReminders(failing as never, SIX_AM);
    expect(r.sent).toBe(0);
    expect(r.skipped.unread).toBe(1);
    expect(notifyAthlete).not.toHaveBeenCalled();
    const next = await dispatchMorningReminders(db.client as never, '2026-10-13T03:05:00Z');
    expect(next.sent).toBe(1);
  });

  it("the club's workout while the packs are not clear: announced once, with its distance and without a pace", async () => {
    const said = async (goal: string) => {
      seed();
      db.tables.groups[0].pace_profile = { marathonGoal: goal };
      plan(null, [FIVE_BY_ONE]);
      notifyAthlete.mockClear();
      expect((await dispatchMorningReminders(db.client as never, SIX_AM)).sent).toBe(1);
      return JSON.stringify(notifyAthlete.mock.calls[0][0].copy('he'));
    };
    expect(await said('SUB 2:30')).toMatch(/[3-6]:\d\d/);
    const unclear = await said('TBD');
    expect(unclear).toContain('5 × 1');
    expect(unclear).not.toMatch(/(?<!\d)[3-6]:\d\d(?!\d)/);
  });

  it('the personal weeks not read: the club\'s workout is not announced instead, and the next tick sends their own', async () => {
    seed();
    plan(null, [EASY]);
    plan(SHAHAR, [FIVE_BY_ONE]);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = failingReads(db.client, (t, c) => t === 'weekly_plans' && filtersBy(c, 'in', 'athlete_id'));
    const r = await dispatchMorningReminders(failing as never, SIX_AM);
    expect(r).toMatchObject({ sent: 0, skipped: { unread: 1 } });
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect((await dispatchMorningReminders(db.client as never, '2026-10-13T03:05:00Z')).sent).toBe(1);
  });

  it('06:00 on a workout day: exactly one push, with screen 9\'s lines, and a ledger row', async () => {
    seed();
    plan(SHAHAR, [FIVE_BY_ONE]);
    db.tables.athlete_wellness.push({ athlete_id: SHAHAR, date: TODAY, sleep_seconds: 26000, resting_hr: 51 });

    const r = await dispatchMorningReminders(db.client as never, SIX_AM);
    expect(r.sent).toBe(1);
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    const opts = notifyAthlete.mock.calls[0][0];
    expect(opts).toMatchObject({
      athleteId: SHAHAR, kind: 'academy_morning', category: 'workouts',
      tag: `academy-day-${SHAHAR}-${TODAY}`, url: `/dashboard/academy?open=${TODAY}`,
    });
    const plain = (s: string) => s.replace(/[⁦-⁩]/g, '');
    const he = opts.copy('he');
    expect(plain(he.title)).toBe('היום: 5 × 1 ק״מ ב־4:05');
    expect(plain(he.body).split('\n')[0]).toMatch(/^10(\.\d)? ק״מ · כ־\d+ דק׳ · ⌚ נשלח לגרמין$/);
    expect(plain(he.body).split('\n')[1]).toBe('הדופק קצת גבוה הבוקר. אם החזרות כבדות, מותר לעצור ב־4.');
    // push_neutral_text: the phone's own text, the same but for the line about the pulse.
    const phone = { he: opts.pushCopy('he'), en: opts.pushCopy('en') };
    expect(phone.he.title).toBe(he.title);
    expect(phone.he.body.split('\n')[0]).toBe(he.body.split('\n')[0]);
    expect(phone.he.body.split('\n')[1]).toBe('יש הערה על האימון, במסך ההתראות.');
    expect(phone.en.body).not.toMatch(/HR|slept/);

    const ledger = db.tables.scheduled_notifications.filter(n => n.kind === LEDGER_KIND);
    expect(ledger).toHaveLength(1);
    expect(ledger[0].url).toBe(`#ledger:academy-morning:${SHAHAR}:${TODAY}`);
    // The night was stored: nothing had to be fetched.
    expect(fetchNight).not.toHaveBeenCalled();

    // A second tick inside the window sends nothing.
    const again = await dispatchMorningReminders(db.client as never, '2026-10-13T03:05:00Z');
    expect(again.sent).toBe(0);
    expect(again.skipped.sent).toBe(1);
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
  });

  it('an easy week of a club runner (question 28): the reminder is a trainee\'s, so they get none; and where one still holds for a trainee, the pack\'s workout is not told', async () => {
    const { easyWeekBlob } = await import('@/lib/plans/easy-week');
    const { EASY_MARK, forgetEasyUse } = await import('@/lib/watch/easy-hold');
    const plain = (s: string) => s.replace(/[\u2066-\u2069]/g, '');
    const said = async (o: { hold: boolean; week?: boolean; club?: boolean }) => {
      seed(); forgetEasyUse(); notifyAthlete.mockClear();
      if (o.club) db.tables.athletes[0].is_academy = false;
      plan(null, [FIVE_BY_ONE]);
      if (o.hold) db.tables.feature_enablements.push({ feature: EASY_MARK, scope_type: 'athlete', scope_id: SHAHAR, enabled: true, set_by: null, set_at: '2026-10-05T08:00:00Z' });
      if (o.week) { plan(SHAHAR, []); Object.assign(db.tables.weekly_plans.at(-1)!, { parsed_workouts: easyWeekBlob({ workouts: [FIVE_BY_ONE] }, WEEK, WEEK, { days: { 0: 30, 2: 35, 5: 40 }, from: WEEK, checkOn: '2026-10-17' }) }); }
      await dispatchMorningReminders(db.client as never, SIX_AM);
      return notifyAthlete.mock.calls.map(([c]) => plain(`${c.copy('he').title} ${c.copy('he').body}`)).join(' ');
    };
    expect(await said({ hold: false })).toContain('5 × 1');
    expect(await said({ hold: true })).not.toContain('5 × 1');
    expect(await said({ hold: true, week: true })).not.toContain('5 × 1');
    expect(await said({ hold: true, week: true, club: true })).toBe('');
    forgetEasyUse();
  });

  it('past 1,000 nights of everybody due, this morning of theirs is still read (R5-07)', async () => {
    seed();
    plan(SHAHAR, [FIVE_BY_ONE]);
    db.tables.athlete_wellness.push({ athlete_id: SHAHAR, date: TODAY, sleep_seconds: 26000, resting_hr: 51 });
    const rows = db.tables;
    db = createMemoryDb({ schema: SCHEMA, maxRows: 1000 });
    Object.assign(db.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } });
    for (const [t, list] of Object.entries(rows)) db.tables[t].push(...list);
    db.tables.athletes.find((a) => a.id === DANA)!.notification_prefs = ON;
    db.tables.athlete_wellness.unshift(...Array.from({ length: 1000 }, (_, i) => ({ athlete_id: DANA, date: day(-(i % 30)), sleep_seconds: 26000, resting_hr: 50 })));
    await dispatchMorningReminders(db.client as never, SIX_AM);
    const sent = notifyAthlete.mock.calls.map(([o]) => o).find((o) => o.athleteId === SHAHAR);
    expect(sent.copy('he').body).toContain('הדופק קצת גבוה הבוקר');
    expect(fetchNight).not.toHaveBeenCalledWith(expect.anything(), SHAHAR, expect.anything(), expect.anything());
  });

  it('reads the trainee\'s own row, never another trainee\'s', async () => {
    seed();
    plan(DANA, [FIVE_BY_ONE]);   // Dana's personal week
    plan(null, [EASY]);          // the club's
    await dispatchMorningReminders(db.client as never, SIX_AM);
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(notifyAthlete.mock.calls[0][0].copy('he').title.replace(/[⁦-⁩]/g, '')).toMatch(/^היום: /);
    expect(notifyAthlete.mock.calls[0][0].copy('he').title).not.toContain('5 × 1');
  });

  it('fetches a night the sweep has not reached, and drops line 3 when that fails', async () => {
    seed();
    plan(SHAHAR, [FIVE_BY_ONE]);
    await dispatchMorningReminders(db.client as never, SIX_AM);
    expect(fetchNight).toHaveBeenCalledWith(expect.anything(), SHAHAR, TODAY, { timeoutMs: 3000 });
    expect(notifyAthlete.mock.calls[0][0].copy('he').body).not.toContain('\n');
  });

  it('40 people due at once: the line about the night is still judged on all of it', async () => {
    seed({ maxRows: 1000 });
    plan(SHAHAR, [FIVE_BY_ONE]);
    db.tables.athlete_wellness.push({ athlete_id: SHAHAR, date: TODAY, sleep_seconds: 26000, resting_hr: 51 });
    const others = Array.from({ length: 40 }, () => uid());
    db.tables.athletes.push(...others.map((id) => ({ ...db.tables.athletes[0], id, name: 'Other' })));
    db.tables.athlete_wellness.unshift(...others.flatMap((id) => Array.from({ length: 29 }, (_, i) => ({ athlete_id: id, date: day(-i), sleep_seconds: 26000, resting_hr: 48 }))));
    await dispatchMorningReminders(db.client as never, SIX_AM);
    const mine = notifyAthlete.mock.calls.map(([o]) => o).find((o) => o.athleteId === SHAHAR)!;
    expect(mine.copy('he').body).toContain('הדופק קצת גבוה הבוקר');
  });

  it('push_neutral_text: a short night has a text of its own for the phone; a reminder with no pulse and no sleep has none', () => {
    const lines = (key: string | null) => ({ title: { key: 't', params: {} }, facts: [], advice: key ? { key: `trainee.reminder.advice.${key}`, params: {} } : null });
    for (const k of ['rhrHigh', 'rhrHighReps', 'rhrBitHigh', 'rhrBitHighReps', 'sleepLow', 'sleepLowReps']) expect(saysBody(lines(k))).toBe(true);
    for (const k of ['fresh', 'freshQuality', null]) expect(saysBody(lines(k))).toBe(false);
  });

  it('uses a fetched night for line 3', async () => {
    seed();
    plan(SHAHAR, [FIVE_BY_ONE]);
    fetchNight.mockResolvedValue({ sleep_seconds: 26000, resting_hr: 58 });
    await dispatchMorningReminders(db.client as never, SIX_AM);
    expect(notifyAthlete.mock.calls[0][0].copy('he').body).toContain('הדופק גבוה הבוקר');
  });

  it('no push on a rest day', async () => {
    seed();
    plan(SHAHAR, [{ ...FIVE_BY_ONE, dayOfWeek: 3 }]);
    const r = await dispatchMorningReminders(db.client as never, SIX_AM);
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect(r.skipped.noWorkout).toBe(1);
  });

  it('no push without a plan for the week', async () => {
    seed();
    const r = await dispatchMorningReminders(db.client as never, SIX_AM);
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect(r.skipped.noPlan).toBe(1);
  });

  it('no push after a run already done this morning', async () => {
    seed();
    plan(SHAHAR, [FIVE_BY_ONE]);
    db.tables.athlete_activities.push({ id: uid(), athlete_id: SHAHAR, start_time: '2026-10-13T02:30:00Z', activity_type: 'running', distance: 10000, duration: 3000 });
    const r = await dispatchMorningReminders(db.client as never, SIX_AM);
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect(r.skipped.alreadyRan).toBe(1);
  });

  it('no push after a 05:30 run for a 06:00 reminder: start_time is the watch\'s wall clock, not an instant', async () => {
    seed();
    plan(SHAHAR, [FIVE_BY_ONE]);
    // 05:30 local, stored as if UTC (the real instant was 02:30Z).
    db.tables.athlete_activities.push({ id: uid(), athlete_id: SHAHAR, start_time: '2026-10-13T05:30:00+00:00', activity_type: 'running', distance: 10000, duration: 3000 });
    const r = await dispatchMorningReminders(db.client as never, SIX_AM);
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect(r.skipped.alreadyRan).toBe(1);
  });

  it('ranBefore compares the wall clock with the send minute', () => {
    expect(ranBefore('2026-10-13T05:30:00+00:00', TODAY, 6 * 60)).toBe(true);
    expect(ranBefore('2026-10-13T06:30:00', TODAY, 6 * 60)).toBe(false);
    expect(ranBefore('2026-10-12T05:30:00+00:00', TODAY, 6 * 60)).toBe(false);
  });

  it('a library workout sent to the pack says nothing about today\'s: the reminder is as with no delivery at all', async () => {
    const said = async (rows: 'its own' | 'none' | 'the pack\'s') => {
      seed(); plan(SHAHAR, [FIVE_BY_ONE]); notifyAthlete.mockClear();
      if (rows === 'none') db.tables.workout_deliveries.length = 0;
      if (rows === 'the pack\'s') db.tables.workout_deliveries[0].workout_key = `pack:lib:${TODAY}`;
      expect((await dispatchMorningReminders(db.client as never, SIX_AM)).sent).toBe(1);
      return JSON.stringify(notifyAthlete.mock.calls[0][0].copy('he'));
    };
    const none = await said('none');
    expect(await said('the pack\'s')).toBe(none);
    expect(await said('its own')).not.toBe(none);
  });

  it('corrected after it was sent: one reminder as always, and it does not say "on the watch"', async () => {
    const { convertToGarminWorkout } = await import('@/lib/garmin/converter');
    const said = async (now: typeof FIVE_BY_ONE, sent = true) => {
      seed(); notifyAthlete.mockClear();
      Object.assign(db.tables.workout_deliveries[0], { plan_id: plan(SHAHAR, [now]), workout_data: convertToGarminWorkout(FIVE_BY_ONE as never, {}, { paceTarget: true, note: true }) });
      if (!sent) db.tables.workout_deliveries.length = 0;
      expect((await dispatchMorningReminders(db.client as never, SIX_AM)).sent).toBe(1);
      expect((await dispatchMorningReminders(db.client as never, SIX_AM)).sent).toBe(0);
      expect(notifyAthlete).toHaveBeenCalledTimes(1);
      return JSON.stringify(notifyAthlete.mock.calls[0][0].copy('he'));
    };
    const corrected = { ...FIVE_BY_ONE, steps: [run(1, 'warmup', 2000, 340), reps(2, 6, 1000, 245), run(3, 'cooldown', 2000, 340)] };
    expect(await said(FIVE_BY_ONE)).not.toBe(await said(FIVE_BY_ONE, false));
    expect(await said(corrected)).toBe(await said(corrected, false));
  });

  describe('a workout the coach moved to another day for this trainee: it is the workout of its own day, as on their home and the board', () => {
    const THURSDAY = { ...EASY, dayOfWeek: 4 };
    /** The first line of the reminder of Tuesday morning. `sent`: a workout of the plan, by its place in it, and the date it stands on. */
    const said = async (sent: Array<{ i: number; on: string }>, o: { owner?: string | null; now?: unknown[] } = {}) => {
      const { convertToGarminWorkout } = await import('@/lib/garmin/converter');
      const { normalizeParsedWorkouts } = await import('@/lib/plans/normalize-plan');
      seed(); notifyAthlete.mockClear();
      const was = (normalizeParsedWorkouts({ workouts: [FIVE_BY_ONE, THURSDAY] } as never) as unknown as { workouts: ParsedWorkout[] }).workouts;
      const id = plan('owner' in o ? o.owner! : SHAHAR, o.now ?? [FIVE_BY_ONE, THURSDAY], { version: 'published' });
      db.tables.workout_deliveries.length = 0;
      for (const { i, on } of sent) db.tables.workout_deliveries.push({
        id: uid(), athlete_id: SHAHAR, workout_date: on, status: 'success', plan_id: id, workout_key: was[i].workoutKey,
        workout_data: convertToGarminWorkout(was[i], {}, { paceTarget: true, note: true }),
      });
      // Whatever is on the watch: one reminder, to them, for this day, under its own tag.
      expect(await dispatchMorningReminders(db.client as never, SIX_AM)).toMatchObject({ due: 1, sent: 1 });
      expect(await dispatchMorningReminders(db.client as never, SIX_AM)).toMatchObject({ due: 1, sent: 0 });
      expect(notifyAthlete).toHaveBeenCalledTimes(1);
      const opts = notifyAthlete.mock.calls[0][0];
      expect(opts).toMatchObject({ athleteId: SHAHAR, tag: `academy-day-${SHAHAR}-${TODAY}`, url: `/dashboard/academy?open=${TODAY}` });
      return opts.copy('he').body.replace(/[\u2066-\u2069]/g, '').split('\n')[0] as string;
    };
    const ON_WATCH = /⌚ נשלח לגרמין$/, NOT_YET = /עוד לא בשעון$/;

    it.each([['not moved', day(0)], ['moved earlier', day(-1)], ['moved later', day(2)], ['moved to the end of the week', day(4)]])('%s: on the watch', async (_n, on) => {
      expect(await said([{ i: 0, on }])).toMatch(ON_WATCH);
      expect(await said([{ i: 0, on }], { owner: null })).toMatch(ON_WATCH);
    });
    it('another day\'s workout was moved to this one: it does not answer for this day\'s', async () => {
      expect(await said([{ i: 1, on: TODAY }])).toMatch(NOT_YET);
      expect(await said([{ i: 1, on: TODAY }, { i: 0, on: day(2) }])).toMatch(ON_WATCH);
    });
    it('only another day\'s was sent, on its own day: nothing of this day is there', async () => {
      expect(await said([{ i: 1, on: day(2) }])).toMatch(NOT_YET);
    });
    it('moved out of the day and corrected since: the watch has the old one', async () => {
      expect(await said([{ i: 0, on: day(2) }], { now: [{ ...FIVE_BY_ONE, steps: [run(1, 'warmup', 9000, 340)] }, THURSDAY] })).toMatch(NOT_YET);
    });
  });

  describe('the club\'s week, edited after it was sent: the words of a day that is not on the watch, and nothing else', () => {
    const THURSDAY = { ...EASY, dayOfWeek: 4 };
    const longer = <W extends { steps: unknown[] }>(w: W): W => ({ ...w, steps: [run(1, 'warmup', 3000, 340), ...w.steps.slice(1)] });
    const MORE = Array.from({ length: 149 }, () => uid());
    /** What every one of them got. Shahar and `n` more are on the club's week; Dana's week is her own. */
    const morning = async (n: number, now: unknown[], o: { sent?: boolean; unread?: 'all' | 'the second hundred'; hangs?: boolean } = {}) => {
      const { convertToGarminWorkout } = await import('@/lib/garmin/converter');
      const { packCopies, packWeekForWatch } = await import('@/lib/plans/pack-copies');
      seed(); notifyAthlete.mockClear();
      Object.assign(db.tables.athletes.find((a) => a.id === DANA)!, { notification_prefs: ON });
      const more = MORE.slice(0, n);
      more.forEach((id, i) => db.tables.athletes.push({ id, coach_id: COACH_ID, name: `T${i}`, role: 'runner', status: 'active', group_id: GROUP, is_academy: true, notification_prefs: ON, garmin_auth: null }));
      const club = plan(null, now, { version: 'published' }), own = plan(DANA, [FIVE_BY_ONE], { version: 'published' });
      const went = packWeekForWatch(packCopies({ workouts: [FIVE_BY_ONE, THURSDAY] })!, 'group2');
      db.tables.workout_deliveries.length = 0;
      if (o.sent !== false) for (const id of [SHAHAR, DANA, ...more]) for (const w of went) db.tables.workout_deliveries.push({
        id: uid(), athlete_id: id, workout_date: day(w.dayOfWeek - 2), status: 'success', plan_id: id === DANA ? own : club, workout_key: w.workoutKey,
        workout_data: convertToGarminWorkout(w, {}, { paceTarget: true, note: true }), created_at: '2026-10-12T08:00:00Z', provider: 'garmin', superseded_at: null, device_confirmed_at: null,
      });
      let asked = 0;
      const client = !o.unread ? db.client : failingReads(db.client as never, (table, calls) => table === 'workout_deliveries'
        && calls.some(([m, a]) => m === 'select' && String(a[0]).includes('superseded_at')) && (asked += 1) > (o.unread === 'all' ? 0 : 1));
      if (o.hangs) {
        // The database never answers this one read.
        const from = client.from.bind(client);
        vi.spyOn(client, 'from').mockImplementation(((t: string) => {
          const q = from(t) as { select: (...a: unknown[]) => unknown }, select = q.select.bind(q);
          q.select = (...a) => {
            const r = select(...a) as { then: unknown };
            if (t === 'workout_deliveries' && String(a[0]).includes('superseded_at')) { asked += 1; r.then = () => new Promise(() => {}); }
            return r;
          };
          return q;
        }) as never);
      }
      expect(await dispatchMorningReminders(client as never, SIX_AM)).toMatchObject({ due: n + 2, sent: n + 2, skipped: {} });
      if (o.hangs) { expect(asked).toBe(1); vi.mocked(client.from).mockRestore(); }
      const reads = (table: string) => db.log.filter((q) => q.op === 'select' && q.table === table).length;
      const counted = { athletes: reads('athletes'), deliveries: reads('workout_deliveries'), groups: reads('groups') };
      const got = notifyAthlete.mock.calls.map(([x]) => ({ to: x.athleteId as string, tag: x.tag, url: x.url, kind: x.kind, ...x.copy('he') as { title: string; body: string } }));
      expect((await dispatchMorningReminders(client as never, SIX_AM)).sent).toBe(0);
      return { got, counted };
    };
    const envelope = (got: Array<{ to: string; tag: unknown; url: unknown; kind: unknown; title: string }>) => got.map(({ to, tag, url, kind, title }) => ({ to, tag, url, kind, title }));
    const SENT = /נשלח לגרמין/, NOT_YET = /עוד לא בשעון/;
    const edited = [longer(FIVE_BY_ONE), THURSDAY];

    it('that day: the same people, the same number, and the sentence there already is', async () => {
      const { got } = await morning(3, edited);
      const before = (await morning(3, edited, { unread: 'all' })).got; // by the send alone, as it was
      const notSent = (await morning(3, edited, { sent: false })).got;
      expect(got).toHaveLength(5);
      expect(envelope(got)).toEqual(envelope(before));
      for (const [i, g] of got.entries()) {
        expect(before[i].body).toMatch(SENT);
        // Her own week was not touched, and goes by its own rule.
        if (g.to === DANA) { expect(g).toEqual(before[i]); continue; }
        expect(g.body).toMatch(NOT_YET);
        expect(g.body).toBe(notSent[i].body);
      }
    });

    it('not edited, or only another day was: word for word as before', async () => {
      for (const now of [[FIVE_BY_ONE, THURSDAY], [FIVE_BY_ONE, longer(THURSDAY)]]) {
        const { got } = await morning(3, now);
        expect(got).toEqual((await morning(3, now, { unread: 'all' })).got);
        for (const g of got) expect(g.body).toMatch(SENT);
      }
    });

    it('is read once for a hundred people, never for each', async () => {
      const none = (await morning(3, edited, { sent: false })).counted;
      const few = (await morning(3, edited)).counted, many = (await morning(149, edited)).counted;
      expect([few.athletes - none.athletes, few.deliveries - none.deliveries]).toEqual([2, 1]); // one more: which group is the review group
      expect([many.athletes - none.athletes, many.deliveries - none.deliveries]).toEqual([3, 2]); // 150 of them on the club's week
      expect(many.groups).toBe(few.groups);
    });

    it('one hundred was not read: they get the words of before, and the others are not touched by it', async () => {
      const { got } = await morning(149, edited, { unread: 'the second hundred' });
      expect(got).toHaveLength(151);
      const club = got.filter((g) => g.to !== DANA);
      expect([club.filter((g) => NOT_YET.test(g.body)).length, club.filter((g) => SENT.test(g.body)).length]).toEqual([100, 50]);
    });

    it('never answered: after about 5 seconds it goes out in the words of before, once, to the same people', async () => {
      const before = (await morning(3, edited, { unread: 'all' })).got;
      const from = performance.now();
      const { got } = await morning(3, edited, { hangs: true });
      const took = performance.now() - from;
      expect(got).toEqual(before);
      expect(took).toBeGreaterThan(4000); expect(took).toBeLessThan(8000);
    }, 12_000);
  });

  describe('what a tick reads', () => {
    const HEAVY = ['workout_deliveries', 'weekly_plans', 'athlete_wellness', 'athlete_activities', 'academy_tests'];
    const read = (tables = HEAVY) => db.log.filter((q) => q.op === 'select' && tables.includes(q.table));

    it('everybody due has had theirs: the ledger is read, and nothing after it', async () => {
      seed(); plan(SHAHAR, [FIVE_BY_ONE]);
      expect(await dispatchMorningReminders(db.client as never, SIX_AM)).toMatchObject({ due: 1, sent: 1 });
      expect(read(['workout_deliveries'])).toHaveLength(1);
      db.log.length = 0;
      expect(await dispatchMorningReminders(db.client as never, '2026-10-13T03:05:00Z')).toEqual({ due: 1, sent: 0, skipped: { disabled: 1, sent: 1 } });
      expect(read()).toEqual([]);
      expect(notifyAthlete).toHaveBeenCalledTimes(1);
    });
    it('one is left: they are reminded, the other is not reminded again, and only theirs is read', async () => {
      seed(); plan(null, [FIVE_BY_ONE]);
      await dispatchMorningReminders(db.client as never, SIX_AM);
      Object.assign(db.tables.athletes.find((a) => a.id === DANA)!, { notification_prefs: ON });
      db.log.length = 0; notifyAthlete.mockClear();
      expect(await dispatchMorningReminders(db.client as never, '2026-10-13T03:05:00Z')).toMatchObject({ due: 2, sent: 1, skipped: { sent: 1 } });
      expect(notifyAthlete.mock.calls.map(([o]) => o.athleteId)).toEqual([DANA]);
      for (const q of read(['workout_deliveries', 'athlete_wellness', 'athlete_activities'])) expect(q.filters.join()).not.toContain(SHAHAR);
    });
    it('of the week\'s deliveries only what may be of the day, and only what arrived', async () => {
      seed(); plan(SHAHAR, [FIVE_BY_ONE]);
      const row = (workout_date: string, workout_key: string | null, status = 'success') => ({ id: uid(), athlete_id: SHAHAR, workout_date, workout_key, status, plan_id: 'p' });
      const kept = [row(TODAY, null), row(TODAY, 'day-4-part-0-single'), row(day(2), 'day-2-part-0-single')];
      db.tables.workout_deliveries.splice(0, 1, ...kept, row(day(1), 'day-3-part-0-single'), row(TODAY, 'day-2-part-0-single', 'failed'), row(day(7), 'day-2-part-0-single'));
      const from = db.client.from.bind(db.client);
      let got: unknown[] = [];
      const spy = vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
        const q = from(t);
        if (t !== 'workout_deliveries') return q;
        const then = q.then.bind(q);
        q.then = ((ok: (r: { data: unknown[] }) => unknown, no: never) => then((r: { data: unknown[] }) => { got = r.data; return ok(r); }, no)) as never;
        return q;
      }) as never);
      await dispatchMorningReminders(db.client as never, SIX_AM);
      spy.mockRestore();
      expect(got).toHaveLength(kept.length);
      expect(got).toEqual(expect.arrayContaining(kept.map(({ workout_date, workout_key }) => expect.objectContaining({ workout_date, workout_key }))));
    });
  });

  it('after the coach\'s own watch push for the day, the reminder takes its tag (one notification)', async () => {
    seed();
    plan(SHAHAR, [FIVE_BY_ONE]);
    db.tables.workout_deliveries[0].plan_id = 'plan-1';
    db.tables.scheduled_notifications.push({ id: uid(), kind: 'plan_pushed', audience_type: 'athlete', audience_id: SHAHAR, schedule_type: 'now', status: 'sent', last_sent_at: '2026-10-12T19:00:00Z', sent_count: 1, url: '/dashboard/program' });
    await dispatchMorningReminders(db.client as never, SIX_AM);
    expect(notifyAthlete).toHaveBeenCalledTimes(1);
    expect(notifyAthlete.mock.calls[0][0].tag).toBe('plan-push-plan-1');
  });

  it('reminderTag: its own per-day tag unless the coach pushed in the last day', () => {
    expect(reminderTag({ athleteId: 'a', workoutDate: TODAY, coachPushed: false, delivery: { plan_id: 'p' } })).toBe(`academy-day-a-${TODAY}`);
    expect(reminderTag({ athleteId: 'a', workoutDate: TODAY, coachPushed: true, delivery: null })).toBe(`academy-day-a-${TODAY}`);
    expect(reminderTag({ athleteId: 'a', workoutDate: TODAY, coachPushed: true, delivery: { plan_id: null } })).toBe(`plan-push-${WEEK}`);
  });

  it('no push when the workouts category is muted', async () => {
    seed({ prefs: { ...ON, workouts: false } });
    plan(SHAHAR, [FIVE_BY_ONE]);
    const r = await dispatchMorningReminders(db.client as never, SIX_AM);
    expect(notifyAthlete).not.toHaveBeenCalled();
    expect(r.skipped.muted).toBe(1);
  });

  it('nobody gets it unless they switched it on (TRAINEE_V2_FOR_ALL is off), and not before the time', async () => {
    seed({ prefs: null });
    plan(SHAHAR, [FIVE_BY_ONE]);
    expect((await dispatchMorningReminders(db.client as never, SIX_AM)).sent).toBe(0);
    seed();
    plan(SHAHAR, [FIVE_BY_ONE]);
    expect((await dispatchMorningReminders(db.client as never, '2026-10-13T02:55:00Z')).sent).toBe(0);
    expect(notifyAthlete).not.toHaveBeenCalled();
  });

  describe('Sentry WEB-6: one device read for everyone due, the language from the row already read', () => {
    /** `n` more trainees on the club's plan, reminder on at 06:00; every third in English. */
    const crowd = (n: number) => {
      seed();
      plan(null, [FIVE_BY_ONE]);
      const ids = Array.from({ length: n }, () => uid());
      ids.forEach((id, i) => db.tables.athletes.push({
        id, coach_id: COACH_ID, name: `T${i}`, role: 'runner', status: 'active', group_id: GROUP, is_academy: true,
        notification_prefs: { ...ON, ...(i % 3 === 0 ? { language: 'en' } : {}) }, garmin_auth: null,
      }));
      return ids;
    };
    const devicesAndAthletesReads = () => db.log.filter((q) => q.table === 'athletes').length;

    it('3 or 12 trainees due: one device read and the same two athletes reads either way', async () => {
      for (const n of [3, 12]) {
        deviceReads.length = 0;
        notifyAthlete.mockClear();
        const ids = crowd(n);
        const r = await dispatchMorningReminders(db.client as never, SIX_AM);
        expect(r.sent).toBe(n + 1); // the crowd and Shahar
        expect(deviceReads).toHaveLength(1);
        expect(new Set(deviceReads[0])).toEqual(new Set([SHAHAR, ...ids]));
        // Who is due, and which accounts are the review group's (it is no pack).
        expect(devicesAndAthletesReads()).toBe(2);
        // Each push in its person's language, without notifyAthlete reading it again.
        for (const call of notifyAthlete.mock.calls) {
          const i = ids.indexOf(call[0].athleteId);
          expect(call[0].locale).toBe(i >= 0 && i % 3 === 0 ? 'en' : 'he');
        }
      }
    });

    it('the same people are sent to as by the per-person check: no device → skipped, the rest sent, ledger for the sent only', async () => {
      const ids = crowd(4);
      noDevice = new Set([ids[1], SHAHAR]);
      const r = await dispatchMorningReminders(db.client as never, SIX_AM);
      expect(r.sent).toBe(3);
      expect(r.skipped.noSubscription).toBe(2);
      expect(notifyAthlete.mock.calls.map((c) => c[0].athleteId).sort()).toEqual([ids[0], ids[2], ids[3]].sort());
      const ledger = db.tables.scheduled_notifications.filter((n) => n.kind === LEDGER_KIND).map((n) => n.audience_id);
      expect(ledger.sort()).toEqual([ids[0], ids[2], ids[3]].sort());
    });

    it('a failed device read counts as "has one", as the per-person .catch did', async () => {
      crowd(2);
      devicesFail = true;
      const r = await dispatchMorningReminders(db.client as never, SIX_AM);
      expect(r.sent).toBe(3);
      expect(deviceReads).toHaveLength(1);
    });

    it('nobody to send to: no device read at all', async () => {
      seed();
      await dispatchMorningReminders(db.client as never, SIX_AM);
      expect(deviceReads).toHaveLength(0);
    });
  });

  describe('S30: a plan that was never published is not pushed', () => {
    const title = () => notifyAthlete.mock.calls[0][0].copy('he').title.replace(/[\u2066-\u2069]/g, '');
    const send = (at = SIX_AM) => dispatchMorningReminders(db.client as never, at);
    const draft = { status: 'draft' };

    it('only a never-published draft, personal or club: nothing is sent, no ledger row', async () => {
      for (const who of [SHAHAR, null]) {
        seed();
        plan(who, [FIVE_BY_ONE], draft);
        const r = await send();
        expect(r.sent).toBe(0);
        expect(r.skipped.noPlan).toBe(1);
        expect(db.tables.scheduled_notifications).toHaveLength(0);
      }
      expect(notifyAthlete).not.toHaveBeenCalled();
    });

    it('the evening preview goes by the same rule', async () => {
      const at20 = '2026-10-12T17:00:00Z'; // Monday 20:00 in Israel: speaks for TODAY's workout
      const evening = { morningReminder: { enabled: true, time: '20:00' } };
      seed({ prefs: evening });
      plan(SHAHAR, [FIVE_BY_ONE], draft);
      expect((await send(at20)).skipped.noPlan).toBe(1);
      expect(notifyAthlete).not.toHaveBeenCalled();
      seed({ prefs: evening });
      plan(SHAHAR, [FIVE_BY_ONE]);
      expect((await send(at20)).sent).toBe(1);
    });

    it('a week the coach took back is not pushed either, whatever reached a watch before', async () => {
      seed();
      db.tables.workout_deliveries[0].plan_id = plan(SHAHAR, [FIVE_BY_ONE], { ...draft, version: 'unpublished' });
      expect((await send()).skipped.noPlan).toBe(1);
      expect(notifyAthlete).not.toHaveBeenCalled();
    });

    it('a published week edited since is pushed as before', async () => {
      seed();
      plan(null, [EASY]);
      plan(SHAHAR, [FIVE_BY_ONE], { ...draft, version: 'published' });
      expect((await send()).sent).toBe(1);
      expect(title()).toContain('5 × 1');
    });

    it("a week taken back, with a published club week: the club's workout, not marked as on the watch by the old delivery", async () => {
      seed();
      plan(null, [EASY]);
      db.tables.workout_deliveries[0].plan_id = plan(SHAHAR, [FIVE_BY_ONE], { ...draft, version: 'unpublished' });
      expect((await send()).sent).toBe(1);
      expect(title()).not.toContain('5 × 1');
      expect(notifyAthlete.mock.calls[0][0].copy('he').body).not.toContain('נשלח לגרמין');
    });

    it('the same with no club group: nothing, their screens never show the club week', async () => {
      seed();
      db.tables.athletes[0].group_id = null;
      plan(null, [EASY]);
      plan(SHAHAR, [FIVE_BY_ONE], draft);
      expect((await send()).skipped.noPlan).toBe(1);
      expect(notifyAthlete).not.toHaveBeenCalled();
    });

    it("the club's week is not a youth's, nor a trainee's with no pack: nothing, as on their home", async () => {
      for (const [change, table] of [[{ group_id: null }, null], [{ is_youth: true }, null], [{ group_id: null }, 'athlete_pack_history']] as const) {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        clearYouthCache();
        seed();
        Object.assign(db.tables.athletes[0], change);
        plan(null, [EASY]);
        const r = await dispatchMorningReminders(failingReads(db.client, (t) => t === table) as never, SIX_AM);
        expect(r.skipped, JSON.stringify([change, table])).toMatchObject(table ? { unread: 1 } : { noPlan: 1 });
      }
      // Taken out of their pack in the middle of the week: their home hides the club's week at once.
      seed();
      db.tables.athletes[0].group_id = null;
      db.tables.athlete_pack_history.push({ athlete_id: SHAHAR, group_id: GROUP, from_date: '2026-09-01', created_at: '2026-09-01' }, { athlete_id: SHAHAR, group_id: null, from_date: TODAY, created_at: TODAY });
      plan(null, [EASY]);
      expect((await send()).skipped.noPlan).toBe(1);
      expect(notifyAthlete).not.toHaveBeenCalled();
      // Their own week goes out whatever is known about the club's.
      seed();
      plan(null, [EASY]);
      plan(SHAHAR, [FIVE_BY_ONE]);
      expect((await dispatchMorningReminders(failingReads(db.client, (t) => t === 'athlete_pack_history') as never, SIX_AM)).sent).toBe(1);
      clearYouthCache();
    });

    it("the versions are not read: that trainee waits for the next tick and never gets the club's workout; a sent week goes out", async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        seed();
        plan(null, [EASY]);
        plan(SHAHAR, [FIVE_BY_ONE], { ...draft, version: 'published' });
        // A race written by hand beside it answers nothing about the coach's week.
        plan(SHAHAR, [EASY], { ...draft, manual: true });
        db.tables.athletes[1].notification_prefs = ON;
        plan(DANA, [FIVE_BY_ONE]);
        const failing = failingReads(db.client, (t) => t === 'weekly_plan_versions');
        const r = await dispatchMorningReminders(failing as never, SIX_AM);
        expect(r.sent).toBe(1);
        expect(r.skipped.unread).toBe(1);
        expect(notifyAthlete.mock.calls.map((c) => c[0].athleteId)).toEqual([DANA]);
        expect(JSON.stringify(log.mock.calls)).not.toContain(SHAHAR);
        expect((await send('2026-10-13T03:05:00Z')).sent).toBe(1);
        expect(notifyAthlete.mock.calls.map((c) => c[0].athleteId)).toEqual([DANA, SHAHAR]);
      } finally {
        log.mockRestore();
      }
    });
  });

  describe('the ledger row comes before the push', () => {
    const NEXT = '2026-10-13T03:05:00Z';
    const rows = () => db.tables.scheduled_notifications.filter((n) => n.kind === LEDGER_KIND);
    beforeEach(() => { seed(); plan(SHAHAR, [FIVE_BY_ONE]); vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => { vi.mocked(console.error).mockRestore(); });

    it('it is there, with its mark, when the push goes; afterwards the mark is gone and it reads as before', async () => {
      const during: unknown[] = [];
      notifyAthlete.mockImplementationOnce(async () => { during.push(...rows().map((r) => ({ ...r }))); });
      expect((await dispatchMorningReminders(db.client as never, SIX_AM)).sent).toBe(1);
      expect(during).toEqual([expect.objectContaining({ url: `#ledger:academy-morning:${SHAHAR}:${TODAY}`, sent_count: 0, body_en: expect.any(String) })]);
      expect(rows()).toEqual([expect.objectContaining({ audience_type: 'athlete', audience_id: SHAHAR, status: 'sent', sent_count: 1, title_he: 'ledger', body_he: `academy-morning:${SHAHAR}:${TODAY}`, body_en: null })]);
    });
    it('cut between the push and the record: the next tick does not send it again', async () => {
      // Cut: the run never comes back from the send.
      notifyAthlete.mockImplementationOnce(() => new Promise<never>(() => {}));
      void dispatchMorningReminders(db.client as never, SIX_AM);
      await vi.waitFor(() => expect(notifyAthlete).toHaveBeenCalledTimes(1));
      expect(await dispatchMorningReminders(db.client as never, NEXT)).toMatchObject({ sent: 0, skipped: { sent: 1 } });
      expect(notifyAthlete).toHaveBeenCalledTimes(1);
      // Said once, for whoever looks at the job: it is not sent again.
      const { reportUnfinished } = await import('@/lib/cron/tick-ledger');
      const said: string[] = [];
      for (let i = 0; i < 2; i++) await reportUnfinished(db.client as never, new Date(Date.now() + 10 * 60_000), (step) => { said.push(step); });
      expect(said).toEqual([`claimed and never finished: academy-morning:${SHAHAR}:${TODAY}`]);
    });
    it('sent, and the count could not be written: not again', async () => {
      ledgerDown = 'update';
      expect((await dispatchMorningReminders(db.client as never, SIX_AM)).sent).toBe(1);
      ledgerDown = null;
      expect((await dispatchMorningReminders(db.client as never, NEXT)).sent).toBe(0);
      expect(notifyAthlete).toHaveBeenCalledTimes(1);
    });
    it('two ticks at once: one push, one row', async () => {
      const both = await Promise.all([dispatchMorningReminders(db.client as never, SIX_AM), dispatchMorningReminders(db.client as never, SIX_AM)]);
      expect(both.map((r) => r.sent).sort()).toEqual([0, 1]);
      expect(notifyAthlete).toHaveBeenCalledTimes(1);
      expect(rows()).toHaveLength(1);
    });
    it('the row could not be written: nobody is sent to, and the next tick sends once', async () => {
      ledgerDown = 'insert';
      expect(await dispatchMorningReminders(db.client as never, SIX_AM)).toMatchObject({ sent: 0, skipped: { unread: 1 } });
      expect(notifyAthlete).not.toHaveBeenCalled();
      ledgerDown = null;
      expect((await dispatchMorningReminders(db.client as never, NEXT)).sent).toBe(1);
      expect((await dispatchMorningReminders(db.client as never, NEXT)).sent).toBe(0);
      expect(notifyAthlete).toHaveBeenCalledTimes(1);
    });
    it.each([['before anything left: given back, and the next tick sends', false, 1], ['after something left: not again', true, 0]])('the send threw %s', async (_n, left, again) => {
      notifyAthlete.mockImplementationOnce(async (o) => { if (left) o.onStart(); throw new Error('down'); });
      expect((await dispatchMorningReminders(db.client as never, SIX_AM)).sent).toBe(0);
      expect(rows()).toHaveLength(left ? 1 : 0);
      expect((await dispatchMorningReminders(db.client as never, NEXT)).sent).toBe(again);
    });
    it('a row of before this rule, with an id of its own: still told', async () => {
      db.tables.scheduled_notifications.push({ id: uid(), kind: LEDGER_KIND, status: 'sent', url: `#ledger:academy-morning:${SHAHAR}:${TODAY}` });
      expect((await dispatchMorningReminders(db.client as never, SIX_AM)).sent).toBe(0);
      expect(notifyAthlete).not.toHaveBeenCalled();
    });
  });

  it('never throws: a broken read is a quiet morning', async () => {
    db = createMemoryDb({ schema: { groups: ['id'] } });
    await expect(dispatchMorningReminders(db.client as never, SIX_AM)).resolves.toMatchObject({ sent: 0 });
  });
});

describe('two workouts on one day (plans/second-workout-from.ts)', () => {
  const plain = (text: string) => text.replace(/[\u2066-\u2069]/g, '');
  const evening = (more: object = {}) => ({ ...EASY, name: 'ריצת ערב', partKind: 'evening', steps: [run(1, 'run', 5000, 360)], ...more });
  const said = async (workouts: unknown[], sent: string[] = [], owner: string | null = SHAHAR) => {
    seed();
    db.tables.workout_deliveries.length = 0;
    for (const workout_key of sent) db.tables.workout_deliveries.push({ athlete_id: SHAHAR, workout_date: TODAY, status: 'success', workout_key });
    plan(owner, workouts, { version: 'published' });
    await dispatchMorningReminders(db.client as never, SIX_AM);
    await dispatchMorningReminders(db.client as never, SIX_AM);
    expect(notifyAthlete).toHaveBeenCalledTimes(1); // one a day, and one row that says so
    expect(db.tables.scheduled_notifications.filter((n) => n.kind === LEDGER_KIND)).toHaveLength(1);
    const { title, body } = notifyAthlete.mock.calls[0][0].copy('he');
    notifyAthlete.mockClear();
    return [plain(title), plain(body).split('\n')[0]];
  };
  const [FIRST, SECOND] = ['day-2-part-1-main', 'day-2-part-2-evening'];
  const both = [{ ...FIVE_BY_ONE, partKind: 'main' }, evening()];
  afterEach(() => { start.from = null; start.shown = null; });

  it('start day null: word for word what a day with only the main one says', async () => {
    expect(await said(both, [SECOND])).toEqual(await said([both[0]], [SECOND]));
  });
  it('only shown: word for word as with no start day; counted as well: as counted alone', async () => {
    const neither = await said(both, [FIRST, SECOND]);
    start.shown = WEEK;
    expect(await said(both, [FIRST, SECOND])).toEqual(neither);
    start.from = WEEK;
    const pair = await said(both, [FIRST, SECOND]);
    start.shown = null;
    expect(await said(both, [FIRST, SECOND])).toEqual(pair);
    expect(pair).not.toEqual(neither);
  });
  it('one reminder names both, with the km of both', async () => {
    start.from = WEEK;
    const [title, facts] = await said(both, [FIRST, SECOND]);
    expect(title).toBe('היום: 5 × 1 ק״מ ב־4:05 + קל 5 ק״מ');
    const alone = Number(/^[\d.]+/.exec((await said([both[0]]))[1])![0]);
    expect(Number(/^[\d.]+/.exec(facts)![0])).toBeCloseTo(alone + 5, 5);
    expect(facts).toMatch(/דק׳ · ⌚ נשלח לגרמין$/);
  });
  it('says what is on the watch by each one\'s own send', async () => {
    start.from = WEEK;
    expect((await said(both, [SECOND]))[1]).toMatch(/⌚ חלק נשלח לגרמין$/);
    expect((await said(both))[1]).toMatch(/עוד לא בשעון$/);
  });
  it('an optional one is named as such and its km are not asked for', async () => {
    start.from = WEEK;
    const [title, facts] = await said([both[0], evening({ optional: true })]);
    expect(title).toMatch(/ \+ קל 5 ק״מ \(רשות\)$/);
    expect(facts).toBe((await said([both[0]]))[1]);
  });
  it('the club\'s week is said as before', async () => {
    const before = await said(both, [], null);
    start.from = WEEK;
    expect(await said(both, [], null)).toEqual(before);
  });
});
