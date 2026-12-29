import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { COACH_ID } from '@/lib/constants';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { withTextMark } from '@/lib/garmin/watch-text';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { packCopies, packWeekForWatch } from '@/lib/plans/pack-copies';
import { createMemoryDb } from './helpers/memory-db';

/**
 * "On the watch" of a day of the CLUB's week, after a coach corrected ONE pack's pace: only that pack is no longer up to
 * date, though all three paces stand in everybody's step text. The week board, the trainee's home and the morning reminder.
 * Synthetic data only.
 */
vi.setConfig({ testTimeout: 60_000 });
let ids = 0;
const uid = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
const RUNNER = uid(), CLUB = uid(), PACKS = [uid(), uid(), uid()], REVIEW = uid();
const staff = { athleteId: uid(), isStaff: true, isSuperUser: true, email: '', role: 'admin', roles: ['admin'], viewingAsBy: null };
const verified = async () => ({ denied: null, caller: staff });
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: () => verified(), requireStaffCaller: () => verified(), requireCallerForAthlete: () => verified() }));
vi.mock('@/lib/academy/me-reads', async (orig) => ({ ...(await orig<object>()), loadTraineeUnread: async () => 0 }));
const pushed: string[] = [];
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: { copy: (l: string) => { title: string; body: string } }) => { pushed.push(o.copy('he').body); return { subscriptions: 1, delivered: 1 }; },
  subscriptionsForAthletes: async (who: string[]) => who.map((athlete_id) => ({ athlete_id })),
}));
vi.mock('@/lib/wellness/sweep', () => ({ fetchNight: async () => null }));
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));

const WEEK = '2026-12-27', TUE = '2026-12-29', SIX_AM = `${TUE}T04:00:00Z`;
type Three = [number, number | null, number | null];
interface Of { fast?: Three; easy?: Three; metres?: number; times?: number; note?: string; jog?: number }
const paced = (type: 'warmup' | 'interval', durationValue: number, [a, b, c]: Three, notes?: string) => ({
  order: 1, type, durationType: 'distance', durationValue, targetType: 'pace', targetPaceMinPerKm: a, targetPaceMaxPerKm: a, notes,
  group2Pace: { min: b, max: b }, group3Pace: { min: c, max: c } }) as unknown as WorkoutStep;
/** An easy part that the three run the same, and repeats at each pack's pace. */
const week = ({ fast = [240, 250, 260], easy = [300, 300, 300], metres = 1000, times = 5, note = 'ג׳ל', jog = 90 }: Of = {}) => ({ workouts: [{
  dayOfWeek: 2, name: 'חזרות', description: '', partKind: 'single', partIndex: 1, steps: [paced('warmup', 3000, easy), {
    order: 2, type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: times,
    repeatSteps: [paced('interval', metres, fast, note), { order: 2, type: 'recovery', durationType: 'time', durationValue: jog, targetType: 'no_target' }] }],
}] as unknown as ParsedWorkout[] });
/** As the plan builder stores a week, and as the web planner does. */
const STORED = {
  'one list': (o?: Of) => normalizeParsedWorkouts(week(o)) as { workouts: ParsedWorkout[] },
  'three lists': (o?: Of) => normalizeParsedWorkouts(splitIntoGroups(week(o))),
};
type Pack = 1 | 2 | 3;
interface Case { then?: Of; now?: Of; at?: Pack; sentAt?: Pack; stored?: keyof typeof STORED; alarm?: boolean; mark?: boolean; group?: string | null }
const world = ({ then, now, at = 2, sentAt = at, stored = 'one list', alarm = false, mark = true, group = PACKS[at - 1] }: Case) => {
  ids = 100;
  db = createMemoryDb({ schema: SCHEMA, defaults: { scheduled_notifications: () => ({ id: uid() }) }, unique: { scheduled_notifications: [['id']] } });
  Object.assign(db.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } });
  db.tables.groups.push(...['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].map((marathonGoal, i) => ({ id: PACKS[i], name: `${i}`, coach_id: COACH_ID, pace_profile: { marathonGoal } })));
  db.tables.athletes.push({ id: RUNNER, coach_id: COACH_ID, name: 'R', role: 'runner', group_id: group, status: 'active', approved: true, is_academy: true, garmin_auth: 'x',
    notification_prefs: { morningReminder: { enabled: true, time: '06:00' } } });
  db.tables.weekly_plans.push({ id: CLUB, coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: '2026-12-19T10:00:00Z', parsed_workouts: STORED[stored](now) });
  const [w] = packWeekForWatch(packCopies(STORED[stored](then))!, `group${sentAt}`), built = convertToGarminWorkout(w, {}, { paceTarget: alarm });
  db.tables.workout_deliveries.push({ id: uid(), athlete_id: RUNNER, plan_id: CLUB, workout_key: w.workoutKey, workout_date: TUE, status: 'success', provider: 'garmin',
    workout_data: mark ? withTextMark(built) : built, created_at: '2026-12-27T08:00:00Z', superseded_at: null, device_confirmed_at: null });
  return built;
};
const get = async (path: string, mod: Promise<{ GET: (r: Request) => Promise<Response> }>) => {
  const res = await (await mod).GET(new Request(`http://x/api/academy/${path}`, { headers: { authorization: 'Bearer x' } }));
  expect(res.status).toBe(200);
  return res.json();
};
const seen = async () => {
  pushed.length = 0;
  const board = await get(`week-board?athleteId=${RUNNER}&weekStart=${WEEK}`, import('@/app/api/academy/week-board/route'));
  const home = await get(`today?athleteId=${RUNNER}`, import('@/app/api/academy/today/route'));
  await (await import('@/lib/academy/morning-reminder-server')).dispatchMorningReminders(db.client as never, SIX_AM);
  expect(pushed).toHaveLength(1);
  return [board.workouts.find((w: { date: string }) => w.date === TUE).onWatch, home.card.onWatch, !/עוד לא בשעון/.test(pushed[0]) && /נשלח לגרמין/.test(pushed[0])];
};
const marks = async (c: Case) => { world(c); return seen(); };
const ON = [true, true, true], OFF = [false, false, false];

beforeAll(async () => { vi.useFakeTimers({ toFake: ['Date'], now: new Date(SIX_AM) }); await import('@/app/api/academy/week-board/route'); }, 120_000);
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

it('every pack\'s pace is in the text of the step', () => {
  const built = world({}) as unknown as { workoutSegments: Array<{ workoutSteps: Array<{ description?: string; workoutSteps?: Array<{ description?: string }> }> }> };
  const [easy, reps] = built.workoutSegments[0].workoutSteps;
  expect([easy.description, reps.workoutSteps![0].description]).toEqual(['5:00', '4:00 (4:10) ((4:20)) ג׳ל']);
});

describe.each(Object.keys(STORED) as Array<keyof typeof STORED>)('one pack\'s pace was edited after the send, %s', (stored) => {
  const edits: Three[] = [[235, 250, 260], [240, 245, 260], [240, 250, 270]];
  it.each([1, 2, 3] as Pack[])('pack %i: its own takes the mark, another\'s does not', async (at) => {
    for (const alarm of [false, true]) for (const [i, fast] of edits.entries()) {
      expect(await marks({ at, stored, alarm, now: { fast } }), `edited ${i + 1}, alarm ${alarm}`).toEqual(i + 1 === at ? OFF : ON);
    }
  });

  it('the three were the same, or are now: by one\'s own pace', async () => {
    expect(await marks({ stored, now: { easy: [290, 300, 310] } })).toEqual(ON);
    expect(await marks({ stored, now: { easy: [300, 290, 300] } })).toEqual(OFF);
    expect(await marks({ stored, now: { fast: [250, 250, 250] } })).toEqual(ON);
    expect(await marks({ stored, now: { fast: [240, 240, 240] } })).toEqual(OFF);
  });

  it('the pace moved to another pack: a number that is still in the text is not one\'s own', async () => {
    expect(await marks({ stored, now: { fast: [250, 240, 260] } })).toEqual(OFF);
  });

  it.each<[string, Of]>([['the distance', { metres: 800 }], ['the number of repeats', { times: 6 }], ['the rest', { jog: 60 }], ['the note', { note: 'בלי ג׳ל' }]])('%s was edited: nobody\'s is up to date, with another pack\'s pace or without', async (_n, now) => {
    for (const at of [1, 2, 3] as Pack[]) {
      expect(await marks({ at, stored, now })).toEqual(OFF);
      expect(await marks({ at, stored, now: { ...now, fast: edits[at % 3] } })).toEqual(OFF);
    }
  });
});

// Three lists: on one list a pack with no pace of its own runs pack 1's.
/** Pack 3 has no pace in the repeats. */
const drop = (o?: Of) => { const g = STORED['three lists'](o); const s = g.group3.workouts[0].steps[1].repeatSteps![0]; delete s.targetPaceMinPerKm; delete s.targetPaceMaxPerKm; return g; };

it('another pack\'s pace was taken away, or added', async () => {
  world({ stored: 'three lists' }); db.tables.weekly_plans[0].parsed_workouts = drop();
  expect(await seen()).toEqual(ON);
  world({ stored: 'three lists' }); db.tables.weekly_plans[0].parsed_workouts = drop({ fast: [240, 245, 260] });
  expect(await seen()).toEqual(OFF);
  world({ stored: 'three lists' });
  db.tables.workout_deliveries[0].workout_data = withTextMark(convertToGarminWorkout(packWeekForWatch(packCopies(drop())!, 'group2')[0], {}, {}));
  expect(await seen()).toEqual(ON);
});

describe('the runner moved to another pack after the send', () => {
  it('nothing edited: the text holds the new pack\'s pace too; with the pace alarm the watch would hold the old one', async () => {
    expect(await marks({ sentAt: 2, at: 3 })).toEqual(ON);
    expect(await marks({ sentAt: 2, at: 3, alarm: true })).toEqual(OFF);
  });
  it('the new pack\'s pace counts, not the old one\'s', async () => {
    expect(await marks({ sentAt: 2, at: 3, now: { fast: [240, 245, 260] } })).toEqual(ON);
    expect(await marks({ sentAt: 2, at: 3, now: { fast: [240, 250, 270] } })).toEqual(OFF);
  });
});

describe('sent as the coach\'s note alone, when a pack had no pace there, and that pack has one now', () => {
  /** What pack 2 was sent of `then`, and the week as it is `now`. */
  const alone = async (then: Of, now: Of, mark = true) => {
    world({ stored: 'three lists', now });
    const built = convertToGarminWorkout(packWeekForWatch(packCopies(drop(then))!, 'group2')[0], {}, {});
    expect(JSON.stringify(built)).toContain(`"description":"${then.note}"`);
    db.tables.workout_deliveries[0].workout_data = mark ? withTextMark(built) : built;
    return seen();
  };
  it.each(['4:10 ואז 4:05', '4:05 ואז 4:10', '4:10, בסוף 4:05-4:00'])('"%s": the runner\'s pace was corrected to another one in it, and is not taken for what was sent', async (note) => {
    for (const mark of [true, false]) for (const own of note.includes('4:00') ? [245, 240] : [245]) {
      expect(await alone({ note }, { note, fast: [240, own, 260] }, mark), `${own}, ${mark}`).toEqual(OFF);
    }
  });
  it('the one pace in it was a small band, and was corrected inside it', async () => {
    const band = (o: Of, max: number) => { const g = STORED['three lists'](o); g.group2.workouts[0].steps[1].repeatSteps![0].targetPaceMaxPerKm = max; return g; };
    world({ stored: 'three lists' });
    const then = band({ note: '4:10' }, 255); delete then.group3.workouts[0].steps[1].repeatSteps![0].targetPaceMinPerKm;
    db.tables.workout_deliveries[0].workout_data = withTextMark(convertToGarminWorkout(packWeekForWatch(packCopies(then)!, 'group2')[0], {}, {}));
    db.tables.weekly_plans[0].parsed_workouts = band({ note: '4:10' }, 260);
    expect(await seen()).toEqual(OFF);
  });
  it('its only pace is the runner\'s, a rest beside it or not: it stays', async () => {
    for (const note of ['4:10 ג׳ל', '4:10 מנוחה 1:30']) {
      expect(await alone({ note }, { note })).toEqual(ON);
      expect(await alone({ note }, { note, fast: [240, 245, 260] })).toEqual(OFF);
    }
  });
});

it('sent before the texts were marked: the same, and a note with the old pace in it is not today\'s', async () => {
  expect(await marks({ mark: false, now: { fast: [235, 250, 260] } })).toEqual(ON);
  expect(await marks({ mark: false, now: { fast: [240, 245, 260] } })).toEqual(OFF);
  expect(await marks({ mark: false, stored: 'three lists', then: { fast: [250, 250, 250], note: '4:10' }, now: { fast: [240, 245, 260], note: '4:10' } })).toEqual(OFF);
});

describe('whose pack is not known: as before', () => {
  // The screens show them nothing of the club's week, so the answer itself is asked.
  const older = async () => {
    const { clubOlderSent } = await import('@/lib/watch/older-version');
    return [...await clubOlderSent(db.client as never, { athleteId: RUNNER, planRows: db.tables.weekly_plans as never, deliveries: db.tables.workout_deliveries as never, today: TUE })].length > 0;
  };
  it.each([['no pack', null], ['a group that is no pack', REVIEW]])('%s: by the whole text', async (_n, group) => {
    world({ group }); expect(await older()).toBe(false);
    world({ group, now: { fast: [235, 250, 260] } }); expect(await older()).toBe(true);
  });
  it('the packs could not be read: nothing is said, also of an edit', async () => {
    world({ now: { fast: [240, 245, 260] } }); expect(await older()).toBe(true);
    const from = db.client.from.bind(db.client);
    db.client.from = ((t: string) => { if (t === 'groups') throw new Error('down'); return from(t); }) as typeof db.client.from;
    expect(await older()).toBe(false);
  });
});

it('no read more than before: the runner, what was sent and the packs, once each', async () => {
  const { clubOlderSentOf } = await import('@/lib/watch/older-version');
  const reads = async (c: Case, n: number) => {
    world(c);
    const [sent] = db.tables.workout_deliveries as Array<Record<string, unknown>>, [runner] = db.tables.athletes;
    const more = Array.from({ length: n }, () => uid());
    for (const id of more) { db.tables.athletes.push({ ...runner, id }); db.tables.workout_deliveries.push({ ...sent, id: uid(), athlete_id: id }); }
    db.log.length = 0;
    const got = await clubOlderSentOf(db.client as never, [RUNNER, ...more].map((athleteId) => ({ athleteId, planRows: db.tables.weekly_plans as never, deliveries: [sent as never] })), { today: TUE, dates: [TUE] });
    expect([...got.values()].map((s) => s.size)).toEqual(Array(n + 1).fill(0));
    return db.log.map((q) => q.table).sort();
  };
  const plain = await reads({}, 20);
  expect(await reads({ now: { fast: [235, 250, 260] } }, 20)).toEqual(plain);
  expect(plain.filter((t) => t === 'workout_deliveries')).toHaveLength(1);
  expect(plain).toEqual(await reads({}, 0));
});
