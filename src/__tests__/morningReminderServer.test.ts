import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { failingReads, filtersBy } from './helpers/failing-reads';
import { COACH_ID } from '@/lib/constants';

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

const notifyAthlete = vi.fn(async (_opts: any) => {});
let subscriptions = 1;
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

const { dispatchMorningReminders, LEDGER_KIND, ranBefore, reminderTag } = await import('@/lib/academy/morning-reminder-server');

const SHAHAR = uid();
const DANA = uid();
const GROUP = uid();

const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'coach_id', 'name', 'role', 'status', 'group_id', 'is_academy', 'notification_prefs', 'garmin_auth'],
  groups: ['id', 'name', 'coach_id'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
  workout_deliveries: ['athlete_id', 'workout_date', 'status', 'plan_id'],
  scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'url'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type', 'distance', 'duration', 'moving_duration', 'average_hr', 'max_hr', 'laps', 'splits', 'source'],
  athlete_wellness: ['athlete_id', 'date', 'sleep_seconds', 'resting_hr', 'fetched_at'],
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

function plan(athleteId: string | null, workouts: unknown[]) {
  db.tables.weekly_plans.push({
    id: uid(), coach_id: COACH_ID, athlete_id: athleteId, week_start_date: WEEK,
    parsed_workouts: { workouts }, status: 'pushed', created_at: '2026-10-10T10:00:00Z',
  });
}

const ON = { morningReminder: { enabled: true, time: '06:00' } };

function seed(opts: { prefs?: unknown } = {}) {
  db = createMemoryDb({ schema: SCHEMA, defaults: { scheduled_notifications: () => ({ id: uid() }) } });
  db.tables.groups.push({ id: GROUP, name: 'Group B 2:30-2:45', coach_id: COACH_ID });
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

    it('3 or 12 trainees due: one device read and one athletes read either way', async () => {
      for (const n of [3, 12]) {
        deviceReads.length = 0;
        notifyAthlete.mockClear();
        const ids = crowd(n);
        const r = await dispatchMorningReminders(db.client as never, SIX_AM);
        expect(r.sent).toBe(n + 1); // the crowd and Shahar
        expect(deviceReads).toHaveLength(1);
        expect(new Set(deviceReads[0])).toEqual(new Set([SHAHAR, ...ids]));
        expect(devicesAndAthletesReads()).toBe(1);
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

  it('never throws: a broken read is a quiet morning', async () => {
    db = createMemoryDb({ schema: { groups: ['id'] } });
    await expect(dispatchMorningReminders(db.client as never, SIX_AM)).resolves.toMatchObject({ sent: 0 });
  });
});
