import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clubWeeksDb } from './helpers/club-weeks';

/** Item 159, `feedback_quality_hour`. A memory database and a recorder in place of the push: nothing is sent. Synthetic data only. */
let db: ReturnType<typeof clubWeeksDb>;
const h = vi.hoisted(() => ({ told: vi.fn(async (_p: { athleteId: string; url: string }) => {}), on: new Set<string>(), unread: false, painUnread: false, stuck: false, stuckCalls: 0, stuckFor: new Set<string>(), gradeStuck: false, hold: null as Promise<void> | null }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/push', () => ({ notifyAthlete: h.told }));
vi.mock('@/lib/plans/matched-workout', async (orig) => {
  const real = await orig<typeof import('@/lib/plans/matched-workout')>();
  return { ...real, ensureMatchedWorkout: (...a: Parameters<typeof real.ensureMatchedWorkout>) => (h.stuck || h.stuckFor.has(a[2] as string) ? (h.stuckCalls++, new Promise<never>(() => {})) : real.ensureMatchedWorkout(...a)) };
});
vi.mock('@/lib/plan-execution/resolve', () => ({ resolveExecutionVerdict: async () => (h.gradeStuck ? new Promise<never>(() => {}) : null) }));
vi.mock('@/lib/features/server', () => ({
  isFeatureEnabled: async (k: string) => h.on.has(k), featureKnown: async (k: string) => (await h.hold, (k === 'feedback_pain' ? h.painUnread : h.unread) ? null : h.on.has(k)), featureOnForAnyone: async (k: string) => (h.unread ? null : h.on.has(k)),
}));
vi.mock('@/lib/features/club-switch', async (o) => { const real = await o<typeof import('@/lib/features/club-switch')>(); return { ...real, clubSwitchOn: async (...a: Parameters<typeof real.clubSwitchOn>) => (a[0] === 'academy_track_from_form' ? h.on.has(a[0]) : real.clubSwitchOn(...a)) }; });
vi.mock('@/lib/plans/scope-server', async (orig) => ({ ...(await orig<object>()), ownPlanRowsCount: async () => true, youthPlanReader: async () => false }));
vi.mock('@/lib/plans/club-week', async (orig) => ({
  ...(await orig<object>()), withoutClubWeeksNotTheirs: async (_d: unknown, _a: unknown, rows: unknown[]) => rows,
  loadNoClubWeek: async () => () => false, matchIsTheirs: async () => () => true,
}));
vi.mock('@/lib/groups/pack-history', async (orig) => ({ ...(await orig<object>()), loadPackLanes: async () => () => 1 }));
const { notifyMainWorkoutFeedback } = await import('@/lib/post-workout');
const { workoutPlanForGroup } = await import('@/lib/plans/match-athlete-activities');
const { askWaitingRuns } = await import('@/lib/feedback/quality-hour-tick');

const ME = 'me', WEEK = '2026-12-27', TUE = '2026-12-29', WED = '2026-12-30', FRI = '2027-01-01';
const at = (day: string, time: string) => new Date(`${day}T${time}:00+02:00`);
const part = (dayOfWeek: number, km: number, type: string, over: Record<string, unknown> = {}) => ({
  dayOfWeek, name: 'Run', partIndex: 1, expectedDistanceM: km * 1000,
  steps: type === 'interval'
    ? [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, repeatCount: km, targetType: 'pace', targetPaceMinPerKm: 4, repeatSteps: [{ order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: 4 }] }]
    : [{ order: 1, type: 'active', durationType: 'distance', durationValue: km * 1000, targetType: 'no_target' }],
  ...over,
});
const packs = (workouts: unknown[]) => ({ group1: { workouts }, group2: { workouts }, group3: { workouts } });
/** Tuesday 10 km of intervals, Wednesday 8 km easy, Friday 24 km long. `marks`: the days the coach marked. */
const PLAN = (marks: number[] = [2]) => packs([part(2, 10, 'interval', { name: 'אינטרוולים 10×1000' }), part(3, 8, 'active', { name: 'ריצה קלה' }), part(5, 24, 'active', { name: 'ריצה ארוכה' })]
  .map((w) => ({ ...w, ...(marks.includes(w.dayOfWeek) ? { important: true } : {}) })));
const marked = (...days: number[]) => { db.tables.weekly_plans[0].parsed_workouts = PLAN(days); };

const KEY = () => workoutPlanForGroup(PLAN(), 1)!.workouts[0].workoutKey;

let n = 0;
const ran = (day: string, time: string, km: number, over: Record<string, unknown> = {}) => {
  const id = ++n;
  db.tables.athlete_activities.push({ id: `r${id}`, garmin_activity_id: id, athlete_id: ME, distance: km * 1000, activity_type: 'running', start_time: `${day}T${time}:00`, duration: km * 300, ...over });
  return `r${id}`;
};
const synced = (day: string, time: string, of = day) => { vi.setSystemTime(at(day, time)); return notifyMainWorkoutFeedback({ athleteId: ME, dateStr: of, now: at(day, time) }); };
const tick = (day: string, time: string) => { vi.setSystemTime(at(day, time)); return askWaitingRuns(db.client as never, at(day, time)); };
const asked = () => h.told.mock.calls.map(([p]) => new URL(p.url, 'http://x').searchParams.get('run'));
const prompts = () => db.tables.feedback_prompts.map((p) => [p.activity_id, p.planned_kind, p.mode, p.pushed, p.held]);
const forget = () => { h.told.mockClear(); db.tables.feedback_prompts.length = 0; db.tables.scheduled_notifications.length = 0; };

beforeEach(() => {
  n = 0; h.unread = false; h.painUnread = false; h.told.mockClear(); h.on = new Set(['feedback_pain', 'feedback_quality_hour']);
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(TUE, '06:50'));
  db = clubWeeksDb({
    athletes: ['id', 'group_id', 'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason', 'is_academy', 'academy_track', 'academy_intake', 'role', 'extra_roles', 'is_youth', 'birth_date'], feed_items: ['id', 'activity_id', 'deleted_at'],
    athlete_activities: ['id', 'garmin_activity_id', 'strava_activity_id', 'athlete_id', 'distance', 'activity_type', 'start_time', 'duration', 'activity_name', 'garmin_workout_id', 'provider_plan_id', 'workout_title'],
    activity_plan_matches: ['id', 'activity_id', 'athlete_id', 'weekly_plan_id', 'workout_key', 'group_number', 'match_method', 'score', 'evidence', 'resolved_lane', 'lane_source'],
    workout_deliveries: ['id', 'plan_id', 'athlete_id', 'workout_date', 'workout_key', 'status', 'garmin_workout_id', 'provider', 'superseded_at', 'error_message', 'created_at', 'provider_plan_id', 'device_confirmed_at'],
    feedback_prompts: ['id', 'athlete_id', 'activity_id', 'planned_kind', 'mode', 'pushed', 'pushed_on', 'held', 'answered_at', 'dismissed_at', 'created_at'],
    workout_feedback: ['id', 'athlete_id', 'garmin_activity_id'],
    scheduled_notifications: ['id', 'kind', 'title_he', 'body_he', 'body_en', 'audience_type', 'audience_id', 'schedule_type', 'status', 'last_sent_at', 'sent_count', 'url'],
  }, { unique: { feedback_prompts: [['athlete_id', 'activity_id']], scheduled_notifications: [['id']] }, maxRows: 1000 });
  db.tables.athletes.push({ id: ME, group_id: 'g1', availability: 'active', is_academy: false, academy_track: null, is_youth: false, birth_date: '1990-01-01' });
  db.week(WEEK, 'pushed', PLAN());
  for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockClear().mockImplementation(() => {});
});

describe('when', () => {
  it('arrived before 07:30: nothing yet, no card either; at 07:30 one push', async () => {
    const run = ran(TUE, '05:30', 10);
    await synced(TUE, '06:50');
    expect(asked()).toEqual([]);
    expect(prompts()).toEqual([['1', null, 'none', false, 'quality_hour']]);
    expect(await tick(TUE, '07:25')).toBe(0);
    expect(await tick(TUE, '07:30')).toBe(1);
    expect(asked()).toEqual([run]);
    expect(prompts()).toEqual([['1', 'quality', 'card', true, null]]);
    expect(await tick(TUE, '07:35')).toBe(0);
    expect(asked()).toHaveLength(1);
  });
  it('in the coach\'s words when there are some, and in ours when they can not be read', async () => {
    db.tables.app_settings.push({ key: 'feedback_question', value: JSON.stringify({ v: 1, all: { question: 'איך הרגיש?' }, by: null, at: '' }), updated_at: '2026-12-25T08:00:00Z' });
    const words = () => (h.told.mock.calls.at(-1)![0] as unknown as { copy: (l: string) => { body: string } }).copy('he').body;
    ran(TUE, '05:30', 10);
    await synced(TUE, '09:00');
    expect(words()).toContain('איך הרגיש?');
    // Under 21: always the built-in words.
    forget(); db.tables.athletes[0].is_youth = true;
    await synced(TUE, '09:00');
    expect(words()).toContain('איך היה?');
    // No birth date: not known to be 21, so the same.
    forget(); Object.assign(db.tables.athletes[0], { is_youth: false, birth_date: null });
    await synced(TUE, '09:00');
    expect(words()).toContain('איך היה?');
    db.tables.athletes[0].birth_date = '1990-01-01';
    forget(); db.fails('app_settings');
    await synced(TUE, '09:00');
    expect(words()).toContain('איך היה?');
  });
  it('whether they were asked was not read: nobody is asked, the run waits, and the next round asks once', async () => {
    const run = ran(TUE, '05:30', 10);
    db.fails('scheduled_notifications');
    await synced(TUE, '09:00');
    await tick(TUE, '09:05');
    expect(asked()).toEqual([]);
    expect(prompts()).toEqual([['1', null, 'none', false, 'quality_hour']]);
    db.fails(null);
    await tick(TUE, '09:10');
    await tick(TUE, '09:15');
    expect(asked()).toEqual([run]);
  });
  it('the old rule (no feedback_quality_hour): not read, not asked; the next sync of the day asks once', async () => {
    h.on = new Set();
    ran(TUE, '05:30', 10);
    db.fails('scheduled_notifications');
    await synced(TUE, '09:00');
    expect(h.told).not.toHaveBeenCalled();
    db.fails(null);
    await synced(TUE, '09:30');
    await synced(TUE, '09:40');
    expect(h.told).toHaveBeenCalledTimes(1);
  });
  it('two runs of the job together, and a sync beside them: still one push', async () => {
    ran(TUE, '05:30', 10);
    await synced(TUE, '06:50');
    await Promise.all([tick(TUE, '07:30'), tick(TUE, '07:30'), synced(TUE, '07:30')]);
    expect(asked()).toHaveLength(1);
  });
  it('a late run, or a watch that synced late: on arrival; after 22:00 only the card', async () => {
    const run = ran(TUE, '05:30', 10);
    await synced(TUE, '11:20');
    expect(asked()).toEqual([run]);
    forget();
    await synced(TUE, '22:40');
    expect(asked()).toEqual([]);
    expect(prompts()).toEqual([['1', 'quality', 'card', false, 'quiet_hours']]);
  });
  it('yesterday\'s session that arrived this morning is asked; one of last week is not', async () => {
    ran(TUE, '05:30', 10);
    await synced(WED, '09:00', TUE);
    expect(asked()).toHaveLength(1);
    forget();
    await synced('2027-01-05', '09:00', TUE);
    expect(asked()).toEqual([]);
  });
});

describe('the row of the day comes before the push', () => {
  const rows = () => db.tables.scheduled_notifications;
  /** The next writes of the row fail; `saved`: the row was written and only the answer was lost. */
  const noWrites = (saved = false) => {
    const from = db.client.from.bind(db.client);
    return vi.spyOn(db.client, 'from').mockImplementation(((t: string) => {
      const q = from(t);
      if (t !== 'scheduled_notifications') return q;
      const insert = q.insert.bind(q);
      q.insert = ((r: object) => Promise.resolve(saved ? insert(r) : null).then(() => ({ error: { code: '57014', message: 'timeout' } }))) as never;
      return q;
    }) as never);
  };
  it('it is there, with its mark, when the push goes; afterwards the mark is gone', async () => {
    ran(TUE, '05:30', 10);
    const during: unknown[] = [];
    h.told.mockImplementationOnce(async () => { during.push(...rows().map((r) => ({ ...r }))); });
    await synced(TUE, '09:00');
    expect(during).toEqual([expect.objectContaining({ kind: 'post_workout_prompt_ledger', body_en: expect.any(String) })]);
    expect(rows()).toEqual([expect.objectContaining({ audience_id: ME, title_he: 'ledger', sent_count: 1, body_en: null })]);
  });
  it('cut between the push and the record: nothing more that day, also for another marked run', async () => {
    ran(TUE, '05:30', 10);
    h.told.mockImplementationOnce(() => new Promise<never>(() => {}));
    void synced(TUE, '09:00');
    await vi.waitFor(() => expect(h.told).toHaveBeenCalledTimes(1));
    db.tables.feedback_prompts.length = 0;
    await synced(TUE, '09:30'); await tick(TUE, '09:35');
    expect(asked()).toHaveLength(1);
  });
  it.each([['was not written', false], ['was written and the answer lost', true]])('the row %s: not asked, the run waits, and the next round asks once', async (_n, saved) => {
    const run = ran(TUE, '05:30', 10);
    const down = noWrites(saved);
    await synced(TUE, '09:00');
    expect(asked()).toEqual([]);
    expect(rows()).toEqual([]);
    expect(prompts()).toEqual([['1', null, 'none', false, 'quality_hour']]);
    down.mockRestore();
    await tick(TUE, '09:05'); await tick(TUE, '09:10'); await synced(TUE, '09:20');
    expect(asked()).toEqual([run]);
    expect(prompts()).toEqual([['1', 'quality', 'card', true, null]]);
  });
  it('the row not written, and an answer given before the next round: no question', async () => {
    ran(TUE, '05:30', 10);
    const down = noWrites();
    await synced(TUE, '09:00');
    down.mockRestore();
    db.tables.workout_feedback.push({ id: 'f', athlete_id: ME, garmin_activity_id: n });
    await tick(TUE, '09:05');
    expect(asked()).toEqual([]);
  });
  it.each([['before anything left: the row is given back', false, 0], ['after something left: the row stays', true, 1]])('the push threw %s, and this run is not asked about again', async (_n, left, kept) => {
    ran(TUE, '05:30', 10);
    h.told.mockImplementationOnce(async (o) => { if (left) (o as unknown as { onStart: () => void }).onStart(); throw new Error('down'); });
    await synced(TUE, '09:00');
    expect(rows()).toHaveLength(kept);
    await tick(TUE, '09:05'); await synced(TUE, '09:20');
    expect(asked()).toHaveLength(1);
  });
});

describe('one sync, two days', () => {
  it('yesterday evening\'s run and today\'s marked one: today\'s is asked at 07:30, in either order', async () => {
    for (const order of [[TUE, WED], [WED, TUE]]) {
      forget(); db.tables.athlete_activities.length = 0; marked(2, 3);
      ran(TUE, '19:00', 10); const run = ran(WED, '05:30', 8);
      for (const of of order) await synced(WED, '07:05', of);
      expect(asked()).toEqual([]);
      await tick(WED, '07:30'); await tick(WED, '07:35');
      expect(asked()).toEqual([run]);
    }
  });
  it('yesterday\'s was not marked: it does not close today\'s; and yesterday\'s marked run alone waits for 07:30 too', async () => {
    marked(3); ran(TUE, '19:00', 10); const today = ran(WED, '05:30', 8);
    await synced(WED, '07:05', WED); await synced(WED, '07:06', TUE); await tick(WED, '07:30');
    expect(asked()).toEqual([today]);
    forget(); db.tables.athlete_activities.length = 0; marked(2);
    const late = ran(TUE, '19:00', 10);
    await synced(WED, '07:05', TUE);
    expect(asked()).toEqual([]);
    await tick(WED, '07:30');
    expect(asked()).toEqual([late]);
  });
});

describe('already said', () => {
  it.each(['while it waited', 'before the run was looked at'])('an answer given %s: no question', async (when) => {
    ran(TUE, '05:30', 10);
    if (when === 'while it waited') await synced(TUE, '06:50');
    db.tables.workout_feedback.push({ id: 'f', athlete_id: ME, garmin_activity_id: n });
    for (const p of db.tables.feedback_prompts) p.answered_at = '2026-12-29T07:05:00Z';
    await tick(TUE, '07:30'); await synced(TUE, '09:00'); await tick(TUE, '09:05');
    expect(asked()).toEqual([]);
  });
});

describe('a Strava run that becomes the watch\'s: the same row under another number', () => {
  const S = 700, G = 900;
  const strava = () => ran(TUE, '05:30', 10, { garmin_activity_id: -S, strava_activity_id: S });
  const upgrade = () => { db.tables.athlete_activities.at(-1)!.garmin_activity_id = G; };
  it('while it waits: asked once at 07:30, in one row, under the number it has now', async () => {
    const run = strava();
    await synced(TUE, '06:50');
    expect(prompts()).toEqual([['-700', null, 'none', false, 'quality_hour']]);
    upgrade();
    await tick(TUE, '07:30'); await tick(TUE, '07:35'); await synced(TUE, '08:00');
    expect(asked()).toEqual([run]);
    expect(prompts()).toEqual([['900', 'quality', 'card', true, null]]);
  });
  it('answered under the old number: nobody is asked, and nothing waits', async () => {
    strava();
    await synced(TUE, '06:50');
    db.tables.workout_feedback.push({ id: 'f', athlete_id: ME, garmin_activity_id: -S });
    upgrade();
    await tick(TUE, '07:30'); await synced(TUE, '09:00');
    expect(asked()).toEqual([]);
    expect(prompts()).toEqual([['-700', null, 'none', false, 'not_marked']]);
  });
  it('already decided under the old number: not a second time under the new one', async () => {
    strava();
    await synced(TUE, '22:40');
    upgrade();
    await synced(WED, '09:00', TUE);
    expect(asked()).toEqual([]);
    expect(prompts()).toEqual([['-700', 'quality', 'card', false, 'quiet_hours']]);
  });
});

describe('who', () => {
  it('another run on the marked day, and workouts without the mark: not asked', async () => {
    ran(TUE, '05:30', 4);
    await synced(TUE, '09:00');
    ran(WED, '06:00', 8);
    await synced(WED, '09:00');
    ran(FRI, '06:00', 24);
    await synced(FRI, '10:00');
    expect(asked()).toEqual([]);
    expect(prompts()).toEqual([]);
  });
  it('a waiting run that was not the session is closed at 07:30', async () => {
    ran(TUE, '05:30', 4);
    await synced(TUE, '06:30');
    await tick(TUE, '07:30');
    expect(asked()).toEqual([]);
    expect(prompts()).toEqual([['1', null, 'none', false, 'not_marked']]);
  });
  it('a long run the coach marked, and an easy one: asked', async () => {
    marked(3, 5);
    const long = ran(FRI, '06:00', 24);
    await synced(FRI, '10:00');
    expect(asked()).toEqual([long]);
    forget();
    const easy = ran(WED, '06:00', 8);
    await synced(WED, '09:00');
    expect(asked()).toEqual([easy]);
  });
  it('intervals without the mark, or marked "no", or a week from before the marks: not asked', async () => {
    ran(TUE, '05:30', 10);
    marked();
    await synced(TUE, '09:00');
    const old = PLAN([]);
    for (const g of Object.values(old)) (g.workouts[0] as Record<string, unknown>).important = false;
    db.tables.weekly_plans[0].parsed_workouts = old;
    await synced(TUE, '09:05');
    expect([asked(), prompts()]).toEqual([[], []]);
  });
  it('a ride, longer than the session, does not hide it', async () => {
    const run = ran(TUE, '05:30', 10); ran(TUE, '08:00', 40, { activity_type: 'cycling' });
    await synced(TUE, '10:30');
    expect(asked()).toEqual([run]);
  });
  it('an online trainee is never asked; one with no track set is', async () => {
    Object.assign(db.tables.athletes[0], { is_academy: true, academy_track: 'online' });
    ran(TUE, '05:30', 10);
    await synced(TUE, '06:50'); await tick(TUE, '07:30'); await synced(TUE, '09:00');
    expect([asked(), prompts()]).toEqual([[], []]);
    db.tables.athletes[0].academy_track = null;
    await synced(TUE, '09:05');
    expect(asked()).toHaveLength(1);
  });
  it.each([
    ['asked for online, not marked', null, 'רק תכנית אימון און ליין ומעקב', {}, 0, 1], ['asked for the meetings', null, 'שילוב עם מפגשים פיזיים', {}, 1, 1],
    ['nobody knows', null, null, {}, 1, 1], ['the staff said packs', 'frontal', 'רק תכנית אימון', {}, 1, 1], ['the staff said online', 'online', 'שילוב עם מפגשים', {}, 0, 0],
    ['under 21', null, 'רק תכנית אימון', { is_youth: true }, 1, 1], ['not in the academy', null, 'רק תכנית אימון', { is_academy: false }, 1, 1],
  ])('academy_track_from_form, %s: never asked where they were not before', async (_n, academy_track, focus, over, on, off) => {
    Object.assign(db.tables.athletes[0], { is_academy: true, academy_track, academy_intake: focus && { focus }, ...over });
    ran(TUE, '05:30', 10); await synced(TUE, '09:00');
    expect(asked()).toHaveLength(off);
    forget(); h.on.add('academy_track_from_form'); await synced(TUE, '09:05');
    expect(asked()).toHaveLength(on);
  });
  it.each([['2026-12-29', 0], ['2026-12-28', 1]])('on a break with days until %s: asked %i times', async (until, times) => {
    Object.assign(db.tables.athletes[0], { availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'trip', from: '2026-12-20', until }) });
    ran(TUE, '05:30', 10); await synced(TUE, '09:00');
    expect(asked()).toHaveLength(times);
  });
  it('injured, and two skips in a row: the old rules stay', async () => {
    ran(TUE, '05:30', 10);
    db.tables.athletes[0].availability = 'injured';
    await synced(TUE, '09:00');
    expect(prompts()).toEqual([['1', 'quality', 'none', false, null]]);
    db.tables.athletes[0].availability = 'active'; db.tables.feedback_prompts.length = 0;
    for (const d of ['24', '26']) db.tables.feedback_prompts.push({ id: d, athlete_id: ME, activity_id: `x${d}`, planned_kind: 'quality', mode: 'card', pushed: true, pushed_on: `2026-12-${d}`, created_at: `2026-12-${d}T08:00:00Z`, answered_at: null, dismissed_at: null });
    await synced(TUE, '09:05');
    expect(asked()).toEqual([]);
    expect(prompts().at(-1)).toEqual(['1', 'quality', 'card', false, 'muted']);
  });
});

describe('a session a coach moved for one runner', () => {
  beforeEach(() => {
    db.tables.workout_deliveries.push({ id: 'd1', plan_id: 'p1', athlete_id: ME, workout_date: WED, workout_key: KEY(), status: 'success', garmin_workout_id: '77', created_at: '2026-12-27T10:00:00Z' });
  });
  it('is asked on the day it was moved to', async () => {
    const run = ran(WED, '06:00', 10, { garmin_workout_id: '77' });
    await synced(WED, '09:00');
    expect(asked()).toEqual([run]);
  });
  it('and not on the day it left', async () => {
    ran(TUE, '05:30', 10);
    await synced(TUE, '09:00');
    expect(asked()).toEqual([]);
  });
});

describe('a failed read', () => {
  it.each(['athletes', 'activity_plan_matches', 'workout_deliveries'])('%s: nobody is asked, it is logged, and the next run of the job asks', async (table) => {
    const run = ran(TUE, '05:30', 10);
    db.fails(table);
    await synced(TUE, '09:00');
    expect(asked()).toEqual([]);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('feedback.quality-hour'));
    db.fails(null);
    await tick(TUE, '09:05');
    expect(asked()).toEqual([run]);
  });
  it.each(['21:57', '22:30'])('after the last round of the evening (%s): it waits for the next morning', async (time) => {
    const run = ran(TUE, '21:00', 10);
    db.fails('activity_plan_matches');
    await synced(TUE, time);
    db.fails(null);
    for (const p of db.tables.feedback_prompts) p.created_at = at(TUE, time).toISOString();
    await tick(TUE, '22:35');
    expect(asked()).toEqual([]);
    await tick(WED, '07:30');
    expect(asked()).toEqual([run]);
  });
  it('the runs that wait: the job fails, for the tick to report', async () => {
    db.fails('feedback_prompts');
    await expect(tick(TUE, '07:30')).rejects.toBeTruthy();
  });
});

describe('the switch not read', () => {
  it('nobody is asked by the old rule about any run, and the job does not fail', async () => {
    h.unread = true; ran(TUE, '05:30', 10);
    await synced(TUE, '09:00');
    expect([asked(), prompts(), await tick(TUE, '09:05')]).toEqual([[], [], 0]);
    h.unread = false; await synced(TUE, '09:10');
    expect(asked()).toHaveLength(1);
  });
});

describe('feedback_pain not read', () => {
  it('for a runner of the new rule: no push without the question, the run waits, and is asked by the next run of the job', async () => {
    h.painUnread = true; const run = ran(TUE, '05:30', 10);
    await synced(TUE, '09:00');
    expect([asked(), db.tables.scheduled_notifications.length, prompts().map((p) => p[4])]).toEqual([[], 0, ['quality_hour']]);
    h.painUnread = false; await tick(TUE, '09:05');
    expect(asked()).toEqual([run]);
  });
  it('with the switch off: the push without the question, as before', async () => {
    h.painUnread = true; h.on.delete('feedback_quality_hour'); ran(TUE, '05:30', 10);
    await synced(TUE, '09:00');
    expect(h.told).toHaveBeenCalledTimes(1);
  });
  it('featureKnown: a second read of the rows that fails is not "off"', async () => {
    const { featureKnown } = await vi.importActual<typeof import('@/lib/features/server')>('@/lib/features/server');
    const answers = [{ data: [{ feature: 'feedback_quality_hour', scope_type: 'club', scope_id: '*', enabled: true }], error: null }, { data: null, error: { code: '57014' } }];
    const rows = { select: () => rows, in: async () => answers.shift(), eq: async () => answers.shift() };
    const client = { from: (t: string) => (t === 'feature_enablements' ? rows : { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: ME, role: 'runner' }, error: null }) }) }) }) };
    expect(await featureKnown('feedback_quality_hour', ME, client as never)).toBe(true);
    answers.shift(); answers.push({ data: null, error: { code: '57014' } });
    expect(await featureKnown('feedback_quality_hour', ME, client as never)).toBeNull();
  });
});

it('more than a thousand wait: the last of them is asked too', async () => {
  for (let i = 0; i < 1000; i++) db.tables.feedback_prompts.push({ id: `a${String(i).padStart(4, '0')}`, athlete_id: `gone${i}`, activity_id: `g${i}`, held: 'quality_hour', answered_at: null, created_at: at(TUE, '06:00').toISOString() });
  ran(TUE, '05:30', 10);
  db.tables.feedback_prompts.push({ id: 'z', athlete_id: ME, activity_id: '1', held: 'quality_hour', answered_at: null, created_at: at(TUE, '06:50').toISOString() });
  expect(await tick(TUE, '07:30')).toBe(1);
  expect(asked()).toEqual(['r1']);
});

describe('the switch off', () => {
  it('the job reads nothing that waits', async () => {
    h.on.delete('feedback_quality_hour'); db.fails('feedback_prompts');
    expect(await tick(TUE, '09:00')).toBe(0);
  });
  it('as before: the question at once, before 07:30 too, and after a long run', async () => {
    h.on.delete('feedback_quality_hour');
    ran(TUE, '05:30', 10);
    await synced(TUE, '07:10');
    ran(FRI, '06:00', 24);
    await synced(FRI, '10:00');
    expect(prompts().map((p) => p[1])).toEqual(['quality', 'long']);
    expect(asked()).toHaveLength(2);
    expect(await tick(FRI, '10:05')).toBe(0);
  });
  it('feedback_pain off: the switch alone changes nothing', async () => {
    h.on.delete('feedback_pain');
    ran(TUE, '05:30', 10);
    await synced(TUE, '06:50');
    expect(prompts()).toEqual([]);
    expect(h.told).toHaveBeenCalledTimes(1); // the push without a question, as for everybody
  });
});

it('a match that never comes: nobody is asked, the run waits, and the next time asks once', async () => {
  const run = ran(TUE, '08:30', 10);
  h.stuck = true;
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  try {
    const asking = synced(TUE, '09:00');
    await vi.waitFor(() => expect(h.stuckCalls).toBe(1));
    await vi.advanceTimersByTimeAsync(10_000);
    await asking;
    expect(asked()).toEqual([]);
    expect(prompts()).toEqual([['1', null, 'none', false, 'quality_hour']]);
  } finally { h.stuck = false; vi.useFakeTimers({ toFake: ['Date'] }); }
  expect(await tick(TUE, '09:05')).toBe(1);
  expect(asked()).toEqual([run]);
  expect(await tick(TUE, '09:10')).toBe(0);
});

describe('the job has one limit', () => {
  const many = (count: number) => Array.from({ length: count }, (_, i) => {
    const id = `m${String(i).padStart(2, '0')}`;
    db.tables.athletes.push({ ...db.tables.athletes[0], id });
    const run = ran(TUE, '05:30', 10, { athlete_id: id });
    db.tables.feedback_prompts.push({ id: `w${id}`, athlete_id: id, activity_id: String(n), planned_kind: null, mode: 'none', pushed: false, pushed_on: null, held: 'quality_hour', answered_at: null, dismissed_at: null, created_at: at(TUE, '06:50').toISOString() });
    return { id, run };
  });
  const waits = () => db.tables.feedback_prompts.filter((p) => p.held === 'quality_hour').length;
  /** Runs the job on a clock of its own: what it answered, and after how many seconds. */
  const timed = async (time: string) => {
    let over: { said: unknown; after: number } | null = null;
    const from = at(TUE, time).getTime();
    void tick(TUE, time).then((said) => { over = { said, after: (Date.now() - from) / 1000 }; }, (err) => { over = { said: err.name, after: (Date.now() - from) / 1000 }; });
    for (let s = 0; s < 60 && !over; s++) await vi.advanceTimersByTimeAsync(1_000);
    return over as { said: unknown; after: number } | null;
  };
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); h.told.mockReset().mockImplementation(async () => {}); });
  afterEach(() => { h.stuck = false; h.gradeStuck = false; h.hold = null; h.stuckFor.clear(); h.told.mockReset().mockImplementation(async () => {}); vi.useFakeTimers({ toFake: ['Date'] }); });

  it('no match comes: it ends in time, nobody is asked, and the next time asks each of them once', async () => {
    const all = many(12);
    h.stuck = true;
    expect(await timed('07:30')).toEqual({ said: 10, after: 15 });
    expect([asked(), waits()]).toEqual([[], 12]);
    h.stuck = false;
    expect((await timed('07:35'))?.said).toBe(12);
    await timed('07:40');
    expect(asked().sort()).toEqual(all.map((x) => x.run).sort());
  });

  it('those that hang every time do not keep the others from their turn', async () => {
    const all = many(23);
    all.slice(0, 20).forEach((x) => h.stuckFor.add(x.id));
    for (const time of ['07:30', '07:35', '07:40', '07:45', '07:50']) await timed(time);
    expect(asked().sort()).toEqual(all.slice(20).map((x) => x.run).sort());
    expect(waits()).toBe(20);
  });

  it('a read that hangs: the tick goes on, the next time asks once, and what was left behind asks nobody when it wakes', async () => {
    const all = many(3);
    let wake = () => {};
    h.hold = new Promise((r) => { wake = r; });
    expect(await timed('07:30')).toEqual({ said: 'TimeoutError', after: 20 });
    expect([asked(), waits()]).toEqual([[], 3]);
    // It wakes first, before anybody else took the runs: too late all the same.
    wake(); h.hold = null;
    await vi.advanceTimersByTimeAsync(1_000);
    expect([asked(), waits()]).toEqual([[], 3]);
    await timed('07:35'); await timed('07:40');
    expect(asked().sort()).toEqual(all.map((x) => x.run).sort());
  });

  it('a push that hangs: the tick goes on, and it is not sent again', async () => {
    many(3);
    h.told.mockImplementation(() => new Promise<never>(() => {}));
    expect(await timed('07:30')).toEqual({ said: 'TimeoutError', after: 20 });
    expect([asked().length, waits()]).toEqual([3, 0]);
    await timed('07:35');
    expect(asked()).toHaveLength(3);
  });

  it('a run taken near the end is asked without its grade, in time', async () => {
    const all = many(6);
    // All but the last in line, who is begun after ten seconds and whose grade never comes.
    const line = (Math.floor(at(TUE, '07:30').getTime() / 300_000) * 5) % 6;
    const last = all[(line + 5) % 6];
    all.filter((x) => x !== last).forEach((x) => h.stuckFor.add(x.id));
    h.gradeStuck = true;
    expect(await timed('07:30')).toEqual({ said: 6, after: 15 });
    expect(asked()).toEqual([last.run]);
  });
});
