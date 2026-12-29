// Two things that must be right this week, over one in-memory database and the real routes:
// the reminders (which day, whose pace, over a Saturday night and over the new year), and a plan that is taken down after it was sent.
// Synthetic people only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { createMemoryDb, uid } from './helpers/memory-db';

let db: ReturnType<typeof createMemoryDb>;
const h = vi.hoisted(() => ({ who: '' as string, staff: false, purged: [] as string[], pushes: [] as Array<{ athleteId: string; copy: (l: string) => { title: string; body: string }; url: string }> }));
const user = () => ({ athleteId: h.who, role: h.staff ? 'admin' : 'runner', roles: h.staff ? ['admin'] : [], isStaff: h.staff, isSuperUser: h.staff, email: 'x@example.test', name: 'x' });
vi.mock('next/cache', () => ({ revalidateTag: (t: string) => { h.purged.push(t); } }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: () => {} }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: async () => ({ status: 'success' }) }));
vi.mock('@/lib/push', () => ({
  notifyAthlete: async (o: (typeof h.pushes)[number]) => { h.pushes.push(o); return { subscriptions: 1, delivered: 1 }; },
  notifyAthletes: async () => [], localesForAthletes: async () => new Map(), subscriptionsForAthletes: async (ids: string[]) => ids.map((athlete_id) => ({ athlete_id })),
}));
vi.mock('@/lib/wellness/sweep', () => ({ fetchNight: async () => null }));
vi.mock('@/lib/workouts/library', () => ({ saveWorkoutsToLibrary: async () => {} }));
vi.mock('@/lib/plans/match-at-publish', () => ({ matchAtPublish: () => {}, PUBLISH_MATCH_LONG_MS: 1 }));
vi.mock('@/lib/ai/parser', () => ({ parseWorkoutPlan: vi.fn(), EmptyParseError: class extends Error {}, ParseTimeoutError: class extends Error {} }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({ ...(await orig<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller: user() }), requireMember: async () => null, requireStaffCaller: async () => ({ denied: null, caller: user() }) }));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({ ...(await orig<object>()), requireTraineeAccess: async () => ({ denied: null, caller: user(), pair: { isAcademy: true } }) }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user: user() }) }));

const week = await import('@/app/api/plans/week/route');
const weekly = await import('@/app/api/dashboard/weekly/route');
const down = await import('@/app/api/plan-builder/weeks/[week]/unpublish/route');
const copyLast = await import('@/app/api/plan-builder/weeks/[week]/copy-last/route');
const { dispatchMorningReminders } = await import('@/lib/academy/morning-reminder-server');
const { sendEveningWatchReminders } = await import('@/lib/watch/evening-reminder');
const { missingForAthletes } = await import('@/lib/watch/missing');
const { clearYouthCache } = await import('@/lib/youth/world');
const { NextRequest } = await import('next/server');

const [A, B, C, CLUB_RUNNER] = ['1', '2', '3', '4'].map((n) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`);
const WEEK = '2026-12-27', NEXT = '2027-01-03';
const SCHEMA = Object.fromEntries(Object.entries((expected as unknown as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
/** Each has a number of repeats of its own: the reminder says the workout, not its title. */
const KM: Record<string, number> = { 'אימון חמישי': 9, 'אימון שישי': 11, 'אימון שבת': 13, 'אימון ראשון': 14, 'אימון אחר': 16, 'אימון ישן': 17, 'אימון רביעי': 18, 'אימון מועדון': 19, 'אימון אישי': 21 };
const run = (dayOfWeek: number, name: string) => ({
  dayOfWeek, name, workoutKey: `day-${dayOfWeek}-part-1-single`,
  steps: [{ order: 1, type: 'interval', durationType: 'distance', targetType: 'no_target', repeatCount: KM[name] ?? 10, repeatSteps: [
    { order: 1, type: 'interval', durationType: 'distance', durationValue: 1000, targetType: 'pace', targetPaceMinPerKm: 240, targetPaceMaxPerKm: 240, group2Pace: { min: 260, max: 260 }, group3Pace: { min: 300, max: 300 } },
    { order: 2, type: 'recovery', durationType: 'time', durationValue: 120, targetType: 'no_target' },
  ] }],
});
/** Pack 2 has 30 repeats more than pack 1, and pack 3 has 60: the text says whose workout it is. */
const packs = (workouts: object[]) => Object.fromEntries([0, 30, 60].map((more, i) => [`group${i + 1}`, { workouts: (workouts as Array<ReturnType<typeof run>>).map((w) => ({ ...w, steps: w.steps.map((x) => ({ ...x, repeatCount: x.repeatCount + more })) })) }]));
const plan = (week_start_date: string, workouts: object[], athlete_id: string | null = null) => {
  const id = uid(), at = '2026-12-26T10:00:00Z';
  db.tables.weekly_plans.push({ id, coach_id: COACH_ID, week_start_date, athlete_id, status: 'pushed', created_at: at, original_input: '', parsed_workouts: athlete_id ? { workouts } : packs(workouts) });
  db.tables.weekly_plan_versions.push({ id: uid(), week_start: week_start_date, athlete_id, plan_id: id, version: 1, state: 'published', published_at: at, body: { workouts }, source: {} });
  return id;
};
/** The week went out to the watches: somebody else has it. */
const onWatches = (plan_id: string) => db.tables.workout_deliveries.push({ id: uid(), athlete_id: C, plan_id, workout_date: '2026-12-26', status: 'success' });
const person = (id: string, group_id: string, o: object = {}) => db.tables.athletes.push({ id, coach_id: COACH_ID, name: id[0], role: 'runner', status: 'active', approved: true, is_academy: true, is_youth: false, group_id, birth_date: '1990-01-01', garmin_auth: null, garmin_authed_at: '2026-10-01T08:00:00Z', has_garmin: false, notification_prefs: null, ...o });
const at = (time: string) => ({ notification_prefs: { morningReminder: { enabled: true, time } } });
const now = (iso: string) => { vi.setSystemTime(new Date(iso)); };
/** The academy's reminder at this moment: "who: workout, of which pack". */
const remind = async (iso: string) => {
  now(iso); h.pushes.length = 0;
  await dispatchMorningReminders(db.client as never, new Date(iso).toISOString());
  return h.pushes.map((p) => {
    const c = p.copy('he'), text = `${c.title} ${c.body}`.replace(/[\u2066-\u2069]/g, '');
    const n = Number(/(\d+) × 1/.exec(text)?.[1]);
    const said = [0, 30, 60].flatMap((more, i) => Object.keys(KM).filter((k) => KM[k] + more === n).map((k) => `${k} ${i + 1}`));
    return `${p.athleteId[0]}: ${said.join('+') || text}`;
  }).sort();
};
const json = async (r: Response) => { expect(r.status).toBe(200); return r.json(); };
const as = async <T>(who: string, f: () => Promise<T>) => { h.who = who; return f(); };
const board = (who: string, w = WEEK) => as(who, async () => json(await week.GET(new NextRequest(`http://x/api/plans/week?weekStart=${w}&lane=mine`))));
const home = (who: string) => as(who, async () => json(await weekly.GET(new NextRequest('http://x/api/dashboard/weekly'))));
const takeDown = async (who?: string) => { h.staff = true; h.who = CLUB_RUNNER; const r = await down.POST(new NextRequest(`http://x/u${who ? `?athleteId=${who}` : ''}`, { method: 'POST' }), { params: Promise.resolve({ week: WEEK }) }); h.staff = false; return json(r); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T09:00:00+02:00') });
  for (const k of ['info', 'warn'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  Object.assign(h, { who: '', staff: false }); h.purged.length = 0; h.pushes.length = 0; clearYouthCache();
  db = createMemoryDb({ schema: { ...SCHEMA, athletes: [...SCHEMA.athletes, 'has_garmin'] }, unique: { scheduled_notifications: [['id']] }, defaults: { scheduled_notifications: () => ({ id: uid() }) } });
  Object.assign(db.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) }, rpc: async () => ({ data: true, error: null }) });
  ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'].forEach((marathonGoal, i) => db.tables.groups.push({ id: `g${i + 1}`, name: `Group ${i + 1}`, coach_id: COACH_ID, pace_profile: { marathonGoal }, created_at: `2026-01-0${i + 1}` }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the reminder: which day, and whose workout', () => {
  const people = (time: string) => { person(A, 'g1', at(time)); person(B, 'g2', at(time)); person(C, 'g3', at(time)); };
  const both = () => { plan(WEEK, [run(4, 'אימון חמישי'), run(5, 'אימון שישי'), run(6, 'אימון שבת')]); plan(NEXT, [run(0, 'אימון ראשון'), run(4, 'אימון אחר')]); };
  it.each([['31.12', '2026-12-31T06:00:00+02:00', 'חמישי'], ['1.1', '2027-01-01T06:00:00+02:00', 'שישי'], ['Saturday 2.1', '2027-01-02T06:00:00+02:00', 'שבת'], ['Sunday 3.1, of the next week\'s plan', '2027-01-03T06:00:00+02:00', 'ראשון']])(
    'in the morning of %s: that day, each with the workout of their pack', async (_n, iso, name) => {
      people('06:00'); both();
      expect(await remind(iso)).toEqual([`1: אימון ${name} 1`, `2: אימון ${name} 2`, `3: אימון ${name} 3`]);
    });
  it.each([['30.12', '2026-12-30T20:00:00+02:00', 'חמישי'], ['31.12, for 1.1', '2026-12-31T20:00:00+02:00', 'שישי'], ['Saturday 2.1, for Sunday', '2027-01-02T20:00:00+02:00', 'ראשון']])(
    'in the evening of %s: the day after, each with the workout of their pack', async (_n, iso, name) => {
      people('20:00'); both();
      expect(await remind(iso)).toEqual([`1: אימון ${name} 1`, `2: אימון ${name} 2`, `3: אימון ${name} 3`]);
    });
  it('Saturday night with the next week not out: nobody hears of last Sunday\'s workout', async () => {
    person(A, 'g1', at('20:00')); plan(WEEK, [run(0, 'אימון ישן'), run(6, 'אימון שבת')]);
    expect(await remind('2027-01-02T20:00:00+02:00')).toEqual([]);
  });
  it('the last minutes before the year turns are still for 1.1, and it is said once', async () => {
    person(A, 'g1', at('23:45')); both();
    expect(await remind('2026-12-31T23:45:00+02:00')).toEqual(['1: אימון שישי 1']);
    expect(await remind('2026-12-31T23:55:00+02:00')).toEqual([]);
  });
  it('the 20:00 "not on your watch" of Saturday 2.1 asks about Sunday of the next week, and of 31.12 about 1.1', async () => {
    person(CLUB_RUNNER, 'g1', { is_academy: false });
    onWatches(plan(WEEK, [run(0, 'אימון ישן')]));
    now('2027-01-02T20:00:00+02:00');
    expect(await sendEveningWatchReminders(db.client as never)).toBe(0); // last Sunday is not next Sunday
    onWatches(plan(NEXT, [run(0, 'אימון ראשון')]));
    expect(await sendEveningWatchReminders(db.client as never)).toBe(1);
    db.tables.weekly_plans[0].parsed_workouts = { workouts: [run(5, 'אימון שישי')] };
    now('2026-12-31T20:00:00+02:00');
    expect(await sendEveningWatchReminders(db.client as never)).toBe(1);
  });
});

describe('a plan that is taken down after it was sent', () => {
  beforeEach(() => { person(A, 'g1', at('06:00')); person(CLUB_RUNNER, 'g2', { is_academy: false }); });
  const everything = async (who: string) => {
    now('2026-12-29T20:00:00+02:00'); h.pushes.length = 0;
    const r = db.tables.athletes.find((a) => a.id === who)!;
    return {
      board: (await board(who)).hasPlan, home: (await home(who)).hasPlan,
      onWatch: (await missingForAthletes([r as never], WEEK, '2026-12-30', db.client as never, { orThrow: true })).get(who)!.expected.includes('2026-12-30'),
      evening: (await sendEveningWatchReminders(db.client as never), h.pushes.some((p) => p.athleteId === who)),
    };
  };
  const NONE = { board: false, home: false, onWatch: false, evening: false }, ALL = { board: true, home: true, onWatch: true, evening: true };
  it('the club\'s week: gone from the board and home, nothing is asked of a watch, no reminder, and the saved copies are dropped', async () => {
    onWatches(plan(WEEK, [run(3, 'אימון רביעי')]));
    expect([await everything(CLUB_RUNNER), await everything(A)]).toEqual([ALL, ALL]);
    h.purged.length = 0;
    expect(await takeDown()).toEqual({ ok: true });
    expect(h.purged).toContain('weekly-plans');
    expect([await everything(CLUB_RUNNER), await everything(A)]).toEqual([NONE, NONE]);
    expect(await remind('2026-12-30T06:00:00+02:00')).toEqual([]);
  });
  it('the same week, not taken down: the reminder does go', async () => {
    plan(WEEK, [run(3, 'אימון רביעי')]);
    expect(await remind('2026-12-30T06:00:00+02:00')).toEqual(['1: אימון רביעי 1']);
  });
  it('what is on a watch already stays recorded there: nothing is deleted from it by itself', async () => {
    const id = plan(WEEK, [run(3, 'אימון רביעי')]);
    db.tables.workout_deliveries.push({ id: 'd', athlete_id: CLUB_RUNNER, plan_id: id, workout_date: '2026-12-30', workout_key: 'day-3-part-1-single', status: 'success', garmin_workout_id: 'w' });
    await takeDown();
    expect(db.tables.workout_deliveries).toMatchObject([{ id: 'd', status: 'success', garmin_workout_id: 'w' }]);
  });
  it('a trainee\'s own week, with the club\'s out: board, home and the reminder say the same thing', async () => {
    plan(WEEK, [run(3, 'אימון מועדון')]); plan(WEEK, [run(3, 'אימון אישי')], A);
    const names = async () => { const [b, m] = [await board(A), await home(A)]; return [b, m].map((x) => (x.sessions as Array<{ name: string }> | undefined)?.map((s) => s.name) ?? []); };
    expect(await names()).toEqual([['אימון אישי'], ['אימון אישי']]);
    expect(await takeDown(A)).toEqual({ ok: true });
    const [onBoard, onHome] = await names();
    expect(onHome).toEqual(onBoard);
    expect((await remind('2026-12-30T06:00:00+02:00')).map((x) => x.slice(3).replace(/ \d$/, ''))).toEqual(onBoard);
  });
});

describe('a one-day session on a day the week calls a rest', () => {
  const rest = (dayOfWeek: number, name = 'מנוחה') => ({ dayOfWeek, name, steps: [] });
  const session = () => db.tables.day_sessions.push({ id: uid(), session_date: '2026-12-30', title: 'אימון פתע', status: 'published', published_at: '2026-12-28T10:00:00Z', steps: run(3, 'x').steps });
  const wednesday = async (who: string) => {
    const [b, m] = [await board(who), await home(who)];
    return [b, m].map((x) => (x.sessions as Array<{ dayOfWeek: number; name: string }>).filter((s) => s.dayOfWeek === 3).map((s) => s.name));
  };
  beforeEach(() => { person(A, 'g1'); person(CLUB_RUNNER, 'g2', { is_academy: false }); });
  it.each([['מנוחה'], ['יום מנוחה'], ['']])('the club\'s rest, "%s": the session is on the board and on home, and the rest is not beside it', async (name) => {
    plan(WEEK, [run(2, 'אימון שלישי'), rest(3, name)]); session();
    expect(await wednesday(CLUB_RUNNER)).toEqual([['אימון פתע'], ['אימון פתע']]);
  });
  it('a rest in a trainee\'s own week stays theirs', async () => {
    plan(WEEK, [run(2, 'אימון מועדון')]); plan(WEEK, [run(2, 'אימון אישי'), rest(3)], A); session();
    expect((await wednesday(A)).flat()).not.toContain('אימון פתע');
  });
  it('a workout of the club\'s week still wins its day, also one with a name and no steps; with no session the rest is as it was', async () => {
    plan(WEEK, [run(2, 'אימון שלישי'), rest(3, 'אימון כוח')]); session();
    expect((await wednesday(CLUB_RUNNER)).flat()).not.toContain('אימון פתע');
    db.tables.day_sessions.length = 0;
    db.tables.weekly_plans[0].parsed_workouts = { workouts: [run(2, 'אימון שלישי'), rest(3)] };
    expect((await wednesday(CLUB_RUNNER)).flat()).not.toContain('אימון פתע');
  });
});

it.each([['own', true, ['4 אימון אישי', '6 אימון שבת']], ['club', false, ['4 אימון מועדון']]] as const)('a trainee\'s week copied over the turn of the year, from their %s last week: the same days, and last week is as it was', async (from, own, days) => {
  person(A, 'g1');
  plan(WEEK, [run(4, 'אימון מועדון')]);
  if (own) plan(WEEK, [run(4, 'אימון אישי'), run(6, 'אימון שבת')], A);
  const before = JSON.stringify(db.tables.weekly_plans);
  h.staff = true; h.who = CLUB_RUNNER;
  const r = await json(await copyLast.POST(new NextRequest(`http://x/c?athleteId=${A}`, { method: 'POST', body: '{}' }), { params: Promise.resolve({ week: NEXT }) }));
  expect(r).toMatchObject({ copiedFrom: from, draft: { week_start: NEXT, athlete_id: A, state: 'draft' } });
  expect((r.draft.body.workouts as Array<{ dayOfWeek: number; name: string }>).map((w) => `${w.dayOfWeek} ${w.name}`)).toEqual(days);
  expect(JSON.stringify(db.tables.weekly_plans)).toBe(before);
});
