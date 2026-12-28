import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import expected from '@/lib/supabase/expected-schema.json';
import { COACH_ID } from '@/lib/constants';
import { CLUB_SCOPE_ID } from '@/lib/features/flags';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * S37: an academy trainee with no club group, and a youth, whose week nobody wrote has NO PLAN. They
 * are never held against the club's week, on any screen of their staff. A trainee of the academy who is
 * also in a club pack, and a club runner, get what they always got: the club's week is theirs.
 *
 * The routes run for real over one in-memory database; only who is asking is mocked.
 */

const ONLY = uid();   // academy, no club group, no week written
const BOTH = uid();   // academy and a club pack, no week written
const OWN = uid();    // academy, no club group, a week of their own
const LEFT = uid();   // academy, no club group today; in a pack when last week started
const CLUBBER = uid();
const YOUTH = uid();  // a youth with a pack
const COACH = uid();
const GROUP = uid();
const NAMES: Record<string, string> = { [ONLY]: 'Only', [BOTH]: 'Both', [OWN]: 'Own', [LEFT]: 'Left', [CLUBBER]: 'Clubber', [YOUTH]: 'Young' };

type Who = { athleteId: string; isStaff: boolean; isSuperUser: boolean; email: string; role: string; roles: string[]; viewingAsBy: null };
const AS_COACH: Who = { athleteId: COACH, isStaff: true, isSuperUser: true, email: '', role: 'admin', roles: ['admin'], viewingAsBy: null };
let who: Who = AS_COACH;
const verified = async () => ({ denied: null, caller: who });

/** The first week of the rule (lib/plans/club-week-from.ts): long ago, so every week here follows it, but where a test sets it. */
const ALWAYS = '2000-01-02';
let ruleFrom: string | null = ALWAYS;
vi.mock('@/lib/plans/club-week-from', () => ({ get CLUB_WEEK_RULE_FROM() { return ruleFrom; } }));

vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: () => verified(), requireCallerForAthlete: () => verified(), requireStaffCaller: () => verified(), requireMember: async () => null,
}));
vi.mock('@/lib/academy/pairing-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/pairing-server')>()),
  mayCoach: async () => true, visibleTraineeIds: async () => null, academyTraineesNotYours: async () => [], monitoredTrainees: async () => [],
}));
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<typeof import('@/lib/features/server')>()), isFeatureEnabled: async () => false,
}));

const mails: Array<{ rows: Array<{ name: string }> }> = [];
let mailDown = false;
/** Runs in the pause before the report's second try. */
let onRetry: null | (() => void) = null;
vi.mock('@/lib/email', async (orig) => ({
  ...(await orig<typeof import('@/lib/email')>()),
  sendAcademyWeeklyReport: async (m: (typeof mails)[number]) => { mails.push(m); if (mailDown) throw new Error('no answer'); return { ok: true }; },
}));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/academy/load-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/academy/load-server')>()), sweepActivityLoads: async () => ({}),
}));

const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables)
  .map(([t, d]) => [t, Object.keys(d.columns)]));
let db: ReturnType<typeof createMemoryDb>;
/** Reads of `weekly_plans` that fail: the personal weeks, the club's, or none. */
let failing: null | 'own' | 'club' | 'athlete_activities' | 'athletes' | 'athlete_pack_history' = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ ...db.client, from: (t: string) => maybeFail(t) }) }));
const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
const failed: unknown = new Proxy({}, {
  get: (_t, prop) => (prop === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: TIMEOUT }).then(ok) : () => failed),
});
function maybeFail(table: string) {
  const real = db.client.from(table) as unknown as Record<string, (...a: unknown[]) => unknown>;
  if (failing === table) return failed as typeof real;
  if (table !== 'weekly_plans' || (failing !== 'own' && failing !== 'club')) return real;
  let club = false;
  const chain: unknown = new Proxy(real, {
    get(_t, prop: string) {
      if (prop === 'then') {
        const hit = failing === (club ? 'club' : 'own');
        return (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => (hit
          ? Promise.resolve({ data: null, error: TIMEOUT }).then(ok, no)
          : (real as unknown as PromiseLike<unknown>).then(ok, no));
      }
      return (...args: unknown[]) => {
        if (prop === 'is' && args[0] === 'athlete_id') club = true;
        real[prop](...args);
        return chain;
      };
    },
  });
  return chain;
}

const WEEK = planWeekStartOf();
const LAST = addDaysToDateStr(WEEK, -7);
const TODAY = israelToday();
const at = (week: string, day: number) => addDaysToDateStr(week, day);

/** Five sessions, Sunday to Thursday, of 10 km each. */
const week = (name: string) => ({
  workouts: Array.from({ length: 5 }, (_, d) => ({
    dayOfWeek: d, name: `${name} ${d}`, description: '', workoutKey: `day-${d}-part-1-single`, distanceMinKm: 10, distanceMaxKm: 10,
    steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 300 }],
  })),
});
const run = (athleteId: string, date: string, metres = 10000) => {
  const id = uid();
  db.tables.athlete_activities.push({
    id, athlete_id: athleteId, start_time: `${date}T06:00:00Z`, distance: metres, duration: metres * 0.3, moving_duration: metres * 0.3, average_pace: 300,
    activity_type: 'running', source: 'garmin', garmin_activity_id: db.tables.athlete_activities.length + 1,
    laps: Array.from({ length: Math.round(metres / 1000) }, () => ({ distance: 1000, duration: 300, averagePace: 300 })),
  });
  return id;
};
const plan = (athleteId: string | null, weekStart: string, name: string, status = 'pushed') => {
  const id = uid();
  db.tables.weekly_plans.push({ id, coach_id: COACH_ID, athlete_id: athleteId, week_start_date: weekStart, status, created_at: `${at(weekStart, -1)}T10:00:00Z`, parsed_workouts: week(name) });
  return id;
};
let runs: Record<string, string>;
let clubLast: string;

beforeEach(async () => {
  ruleFrom = ALWAYS; who = AS_COACH; failing = null; mailDown = false; onRetry = null;
  (await import('@/lib/youth/world')).clearYouthCache();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = createMemoryDb({ schema: SCHEMA, unique: { activity_plan_matches: [['activity_id'], ['athlete_id', 'weekly_plan_id', 'workout_key']] } });
  Object.assign(db.client, { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } });
  db.tables.groups.push({ id: GROUP, name: 'Group 1', coach_id: COACH_ID });
  const person = { coach_id: COACH_ID, status: 'active', approved: true, created_at: '2025-01-01T00:00:00Z', garmin_auth: { t: 1 }, academy_coach_id: COACH, role: 'runner' };
  const add = (id: string, more: Record<string, unknown>) => db.tables.athletes.push({ ...person, id, name: NAMES[id] ?? 'Coach', ...more });
  add(ONLY, { is_academy: true, group_id: null });
  add(BOTH, { is_academy: true, group_id: GROUP });
  add(OWN, { is_academy: true, group_id: null });
  add(LEFT, { is_academy: true, group_id: null });
  add(CLUBBER, { is_academy: false, group_id: GROUP });
  add(YOUTH, { is_academy: true, group_id: GROUP, is_youth: true });
  add(COACH, { is_academy: false, group_id: null, role: 'admin', garmin_auth: null });
  db.tables.athlete_pack_history.push(
    { id: uid(), athlete_id: LEFT, group_id: GROUP, from_date: '2000-01-01', created_at: '2025-01-01T00:00:00Z' },
    { id: uid(), athlete_id: LEFT, group_id: null, from_date: WEEK, created_at: `${WEEK}T00:00:00Z` },
  );
  clubLast = plan(null, LAST, 'Clubweek');
  plan(null, WEEK, 'Clubweek');
  plan(OWN, LAST, 'Ownweek');
  plan(OWN, WEEK, 'Ownweek');
  // Last week everybody ran on Monday, on the day of a club session.
  runs = Object.fromEntries([ONLY, BOTH, OWN, LEFT, CLUBBER, YOUTH].map((id) => [id, run(id, at(LAST, 1))]));
});

async function get(path: string, q = '') {
  const mod = await import(`@/app/api/${path}/route`) as { GET: (r: Request, c?: unknown) => Promise<Response> };
  const { NextRequest } = await import('next/server');
  const res = await mod.GET(new NextRequest(`http://x/api/${path}?${q}`, { headers: { authorization: 'Bearer x' } }), { params: Promise.resolve({}) });
  return { status: res.status, body: await res.json() };
}
const of = <T extends { athleteId: string }>(rows: T[], id: string) => rows.find((r) => r.athleteId === id)!;

// The first import of a route takes longer than a test may.
beforeAll(async () => {
  await import('@/lib/email'); // alone: a second import while its mock is being built gets the real one
  for (const p of ['members', 'queue', 'coach-today', 'trends', 'segments', 'week-board']) await import(`@/app/api/academy/${p}/route`);
  await Promise.all([import('@/app/api/cron/academy-report/route'), import('@/lib/week-story/server'), import('@/lib/post-workout'), import('@/lib/feed/plan-verdicts'), import('@/lib/plans/matched-workout'), import('@/lib/coach/roster-server'), import('@/lib/coach/graded-weeks-server')]);
}, 120_000);

describe('D-01: no week written is "no plan" on every staff screen, never a club week they missed', () => {
  it('members: no plan, no adherence, no low-adherence flag', async () => {
    const { body } = await get('academy/members', `weekStart=${LAST}`);
    for (const id of [ONLY, YOUTH]) {
      const m = of<{ athleteId: string; plannedCount: number; completedCount: number; completionRate: number | null; attention: string[]; weekRuns: number }>(body.members, id);
      expect(m).toMatchObject({ plannedCount: 0, completedCount: 0, completionRate: null, weekRuns: 1 });
      expect(m.attention).toContain('no_plan');
      expect(m.attention).not.toContain('low_adherence');
    }
  });

  it('members: in the academy and in a pack, or with a week of their own: as before', async () => {
    const { body } = await get('academy/members', `weekStart=${LAST}`);
    for (const id of [BOTH, OWN, LEFT]) {
      const m = of<{ athleteId: string; attention: string[] }>(body.members, id);
      expect(m).toMatchObject({ plannedCount: 5, completedCount: 1, completionRate: 0.2 });
      expect(m.attention).toContain('low_adherence');
      expect(m.attention).not.toContain('no_plan');
    }
  });

  it('the pack counts as of the week: a trainee who left it since has the club week they were in, and none after', async () => {
    const { body } = await get('academy/members', `weekStart=${WEEK}`);
    expect(of(body.members, LEFT)).toMatchObject({ plannedCount: 0 });
    expect(of(body.members, BOTH)).toMatchObject({ plannedCount: 5 });
  });

  it('queue: nothing missed, and said to have no plan; a run that reports pain still reaches the coach', async () => {
    const q = async () => (await get('academy/queue', `weekStart=${LAST}`)).body;
    let { rows } = await q();
    expect(of(rows, ONLY)).toMatchObject({ plannedCount: 0, missedCount: 0, pendingCount: 0, workouts: [], noPlan: true });
    for (const id of [BOTH, OWN]) {
      expect(of(rows, id)).toMatchObject({ plannedCount: 5, missedCount: 4, pendingCount: 1, reason: 'missed' });
      expect(of(rows, id)).not.toHaveProperty('noPlan');
    }
    const act = db.tables.athlete_activities.find((a) => a.id === runs[ONLY])!;
    db.tables.workout_feedback.push({ id: uid(), athlete_id: ONLY, garmin_activity_id: act.garmin_activity_id, pain: true, comment: null, wants_feedback: false, created_at: `${at(LAST, 1)}T09:00:00Z` });
    ({ rows } = await q());
    expect(rows[0]).toMatchObject({ athleteId: ONLY, noPlan: true, pendingCount: 1, missedCount: 0, headline: { activityId: runs[ONLY], completed: true } });
  });

  it('coach today: not a streak of missed sessions and not a rest day, and the km they ran are there', async () => {
    run(ONLY, TODAY, 7000);
    run(BOTH, TODAY, 7000);
    const { body } = await get('academy/coach-today');
    const only = of<{ athleteId: string; strip: Array<{ state: string }>; reasons: Array<{ kind: string }>; weekKm: unknown }>(body.trainees, ONLY);
    expect(only).toMatchObject({ noPlan: true, tomorrow: null, weekKm: { done: 7, planned: 0 } });
    expect(only.strip.some((s) => s.state === 'missed')).toBe(false);
    expect(only.reasons.map((r) => r.kind)).not.toContain('missedStreak');
    expect(of(body.trainees, BOTH)).toMatchObject({ weekKm: { planned: 50 } });
    expect(of(body.trainees, BOTH)).not.toHaveProperty('noPlan');
  });

  it('trends: only sessions that were planned for them count', async () => {
    run(ONLY, at(LAST, 2));
    const { body } = await get('academy/trends', 'weeks=2');
    // Both, Own and Left each had five and did one; Only and the youth had none.
    const last = (body.weeks as Array<{ weekStart: string; completionRate: number | null }>).find((w) => w.weekStart === LAST)!;
    expect(last.completionRate).toBeCloseTo(3 / 15);
  });

  it('the weekly mail says it in words, last, and leaves it out of the percent', async () => {
    const { buildWeeklyReport, mailParams } = await import('@/lib/academy/weekly-report');
    const { academyWeeklyReportEmail } = await import('@/lib/email');
    const report = await buildWeeklyReport(LAST);
    expect(of(report.rows, ONLY)).toMatchObject({ plannedCount: 0, completedCount: 0, noPlan: true });
    expect(of(report.rows, BOTH)).toMatchObject({ plannedCount: 5, completedCount: 1 });
    const { html } = academyWeeklyReportEmail(mailParams(report));
    const row = (name: string) => html.slice(html.indexOf(`>${name}</td>`)).split('</tr>')[0];
    expect(row('Only')).toContain('אין תוכנית לשבוע הזה');
    expect(row('Only')).not.toMatch(/\d%|0\/0/);
    expect(row('Both')).toMatch(/1\/5[\s\S]*20%/);
    expect(html.indexOf('>Only<')).toBeGreaterThan(html.indexOf('>Both<'));
    expect(html).toContain('3 מתוך 15');
  });

  it('the trainee\'s page, read by their coach: a season with no plan, not a season missed', async () => {
    const { computeAthleteWeekHistory } = await import('@/lib/academy/report');
    const of2 = (athleteId: string) => computeAthleteWeekHistory({ athleteId, fromWeek: LAST, toWeek: LAST });
    expect(await of2(ONLY)).toMatchObject([{ plannedCount: 0, completedCount: 0, plannedM: 0, ranM: 10000 }]);
    for (const id of [BOTH, OWN, LEFT]) expect(await of2(id)).toMatchObject([{ plannedCount: 5, completedCount: 1, plannedM: 50000 }]);
  });

  it('a plan read that fails is an error, never "no plan"', async () => {
    const { computeAthleteWeekHistory } = await import('@/lib/academy/report');
    for (const read of ['own', 'club'] as const) {
      failing = read;
      for (const path of ['academy/queue', 'academy/coach-today']) {
        expect((await get(path, `weekStart=${LAST}`)).status, `${path} ${read}`).toBe(500);
      }
      // These two stand without the week, and say so: it is named, or it has no percent.
      const { status, body } = await get('academy/members', `weekStart=${LAST}`);
      expect(status, `members ${read}`).toBe(200);
      expect(body.missing, `members ${read}`).toContain('week');
      for (const m of body.members as Array<{ attention: string[] }>) {
        expect(m.attention).not.toContain('no_plan');
        expect(m.attention).not.toContain('low_adherence');
      }
      const trends = await get('academy/trends', 'weeks=2');
      expect(trends.status, `trends ${read}`).toBe(200);
      expect((trends.body.weeks as Array<{ completionRate: number | null }>).map((w) => w.completionRate)).toEqual([null, null]);
      await expect(computeAthleteWeekHistory({ athleteId: ONLY, fromWeek: LAST, toWeek: LAST })).rejects.toBeTruthy();
    }
  });
});

describe('the report over a read that failed', () => {
  it('is an error: not an academy with nobody in it, and not a week in which nobody ran', async () => {
    const { computeAcademyWeekAdherence, computeAthleteWeekHistory } = await import('@/lib/academy/report');
    for (const table of ['athletes', 'athlete_activities'] as const) {
      failing = table;
      await expect(computeAcademyWeekAdherence({ weekStart: LAST }), table).rejects.toBeTruthy();
      await expect(computeAthleteWeekHistory({ athleteId: BOTH, fromWeek: LAST, toWeek: LAST }), table).rejects.toBeTruthy();
    }
  });

  describe('the weekly mail', () => {
    const wait = globalThis.setTimeout;
    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
        if (ms !== 5_000) return wait(fn, ms);
        onRetry?.();
        return wait(fn, 0);
      }) as typeof setTimeout);
    });
    afterEach(() => { vi.restoreAllMocks(); });
    const cron = async () => {
      const { GET } = await import('@/app/api/cron/academy-report/route');
      const res = await GET(new Request('http://x/api/cron/academy-report?force=1'));
      return { status: res.status, body: await res.json() };
    };

    it('is not sent, is tried once more, and the run answers 500', async () => {
      for (const table of ['own', 'club', 'athletes', 'athlete_activities'] as const) {
        failing = table; mails.length = 0;
        expect(await cron(), table).toMatchObject({ status: 500, body: { sent: false, error: `Error ${TIMEOUT.code} ${TIMEOUT.message}` } });
        expect(mails, table).toHaveLength(0);
      }
    });

    it('goes out once when the second try reads', async () => {
      failing = 'athlete_activities'; mails.length = 0;
      onRetry = () => { failing = null; };
      expect(await cron()).toMatchObject({ status: 200, body: { sent: true, athletes: 5 } });
      expect(mails).toHaveLength(1);
      expect(mails[0].rows.find((r) => r.name === 'Both')).toMatchObject({ completedCount: 1, plannedCount: 5 });
    });

    it('that was handed over and got no answer is not sent twice', async () => {
      mails.length = 0; mailDown = true;
      expect((await cron()).status).toBe(500);
      expect(mails).toHaveLength(1);
    });
  });
});

describe('D-02: a run is never scored against a club workout that was not theirs', () => {
  const DAY = () => at(LAST, 1);
  const feed = async (ids: string[]) => {
    const { loadFeedPlanVerdicts } = await import('@/lib/feed/plan-verdicts');
    const { createServerClient } = await import('@/lib/supabase/server');
    const rows = db.tables.athlete_activities.filter((a) => ids.includes(a.id));
    return loadFeedPlanVerdicts(createServerClient(), rows as never, { athleteId: COACH, isStaff: true });
  };
  const matchAll = async (id: string) => {
    const { matchAthleteActivities } = await import('@/lib/plans/match-athlete-activities');
    const { createServerClient } = await import('@/lib/supabase/server');
    return matchAthleteActivities(createServerClient(), id);
  };
  const summary = async (id: string) => {
    const { resolveExecutionSummaries } = await import('@/lib/plan-execution/resolve');
    const { createServerClient } = await import('@/lib/supabase/server');
    const { DEFAULT_ACADEMY_SETTINGS } = await import('@/lib/academy/settings');
    return (await resolveExecutionSummaries(createServerClient(), [runs[id]], DEFAULT_ACADEMY_SETTINGS.tolerances))[0];
  };
  const matched = async (id: string, opts?: { readOnly?: boolean }) => {
    const { ensureMatchedWorkout } = await import('@/lib/plans/matched-workout');
    const { createServerClient } = await import('@/lib/supabase/server');
    return ensureMatchedWorkout(createServerClient(), runs[id], id, opts);
  };
  const store = (athleteId: string, planId: string, method = 'auto') => db.tables.activity_plan_matches.push({
    id: uid(), activity_id: runs[athleteId], athlete_id: athleteId, weekly_plan_id: planId, workout_key: 'day-1-part-1-single', group_number: 1, match_method: method, score: 90,
  });

  it('the feed card: no ring for them, the same ring as before for everybody else', async () => {
    const out = await feed(Object.values(runs));
    expect(out.has(runs[ONLY])).toBe(false);
    expect(out.has(runs[YOUTH])).toBe(false);
    for (const id of [BOTH, OWN, LEFT, CLUBBER]) expect(out.get(runs[id]), NAMES[id]).toMatchObject({ score: expect.any(Number) });
    expect(out.get(runs[OWN])).toMatchObject({ workoutName: 'Ownweek 1' });
    expect(out.get(runs[CLUBBER])).toMatchObject({ workoutName: 'Clubweek 1' });
  });

  it('the feed card: a failed read of the own weeks gives no ring, not the club\'s', async () => {
    failing = 'own';
    expect((await feed([runs[OWN]])).size).toBe(0);
  });

  it('the run page: no verdict and no bands for them, both for everybody else', async () => {
    for (const id of [ONLY, YOUTH, BOTH, OWN, LEFT, CLUBBER]) {
      const { status, body } = await get('academy/segments', `athleteId=${id}&date=${DAY()}&verdict=1&bands=1`);
      expect(status).toBe(200);
      if (id === ONLY || id === YOUTH) expect(body, NAMES[id]).toMatchObject({ verdict: null, bands: null, reason: 'no planned workout for this day' });
      else expect(body.verdict?.status, NAMES[id]).toBe('graded');
    }
  });

  it('the run page: a failed plan read is an error', async () => {
    failing = 'own';
    expect((await get('academy/segments', `athleteId=${OWN}&date=${DAY()}&verdict=1`)).status).toBe(500);
    failing = 'club';
    expect((await get('academy/segments', `athleteId=${BOTH}&date=${DAY()}&verdict=1`)).status).toBe(500);
  });

  it('the matcher: their runs match nothing, everybody else\'s match as before', async () => {
    for (const id of [ONLY, YOUTH]) expect(await matchAll(id)).toEqual({ matched: 0, plans: 0 });
    for (const id of [BOTH, OWN, LEFT, CLUBBER]) expect((await matchAll(id)).matched, NAMES[id]).toBe(1);
    expect(await matched(ONLY)).toBeNull();
    expect(await matched(ONLY, { readOnly: true })).toBeNull();
    expect(await matched(BOTH)).toMatchObject({ workoutKey: 'day-1-part-1-single', weeklyPlanId: clubLast });
  });

  it('a match stored before this fix no longer scores the run; one staff made by hand does', async () => {
    for (const id of [ONLY, BOTH, LEFT, CLUBBER]) store(id, clubLast);
    expect(await summary(ONLY)).toMatchObject({ status: 'unplanned' });
    for (const id of [BOTH, LEFT, CLUBBER]) expect(await summary(id), NAMES[id]).toMatchObject({ status: 'graded' });
    expect(await matched(ONLY)).toBeNull();
    expect(await matched(LEFT)).toMatchObject({ workoutKey: 'day-1-part-1-single' });
    // Nothing stored was touched.
    expect(db.tables.activity_plan_matches).toHaveLength(4);
    db.tables.activity_plan_matches.find((m) => m.athlete_id === ONLY)!.match_method = 'manual';
    expect(await summary(ONLY)).toMatchObject({ status: 'graded' });
    expect(await matched(ONLY)).toMatchObject({ matchMethod: 'manual' });
  });

  it('the old club match does not block the week their coach writes later', async () => {
    store(ONLY, clubLast);
    const own = plan(ONLY, LAST, 'Later');
    expect(await matchAll(ONLY)).toMatchObject({ matched: 1 });
    expect(db.tables.activity_plan_matches).toMatchObject([{ weekly_plan_id: own, activity_id: runs[ONLY] }]);
    expect(await matched(ONLY)).toMatchObject({ weeklyPlanId: own });
  });

  it('a hand-made match is kept when a week is written later', async () => {
    store(ONLY, clubLast, 'manual');
    plan(ONLY, LAST, 'Later');
    expect(await matchAll(ONLY)).toMatchObject({ matched: 0 });
    expect(db.tables.activity_plan_matches).toMatchObject([{ weekly_plan_id: clubLast, match_method: 'manual' }]);
  });

  it('an old week too: a run freed from the club week gets their own week, beside a run tied by hand', async () => {
    const OLD = addDaysToDateStr(WEEK, -21);
    const club = plan(null, OLD, 'Clubweek'), own = plan(ONLY, OLD, 'Later');
    const [free, held] = [run(ONLY, at(OLD, 1)), run(ONLY, at(OLD, 2))];
    const tie = (activityId: string, day: number, method: string) => db.tables.activity_plan_matches.push({
      id: uid(), activity_id: activityId, athlete_id: ONLY, weekly_plan_id: club, workout_key: `day-${day}-part-1-single`, group_number: 1, match_method: method, score: 90,
    });
    tie(free, 1, 'auto');
    tie(held, 2, 'manual');
    await matchAll(ONLY);
    const of = (id: string) => db.tables.activity_plan_matches.filter((m) => m.activity_id === id);
    expect(of(free)).toMatchObject([{ weekly_plan_id: own }]);
    expect(of(held)).toMatchObject([{ weekly_plan_id: club, match_method: 'manual' }]);
  });

  // The rule starts with this week (or is not set at all): last week had begun before it.
  describe.each([['before the rule\'s first week', WEEK], ['with no first week set', null]])('a week %s keeps what it had', (_when, from) => {
    beforeEach(() => { ruleFrom = from; });
    const ties = () => db.tables.activity_plan_matches;

    it('the feed card and the run page score them by the club\'s week', async () => {
      const out = await feed(Object.values(runs));
      for (const id of [ONLY, YOUTH, BOTH, OWN, LEFT, CLUBBER]) expect(out.get(runs[id]), NAMES[id]).toMatchObject({ score: expect.any(Number) });
      expect(out.get(runs[ONLY])).toMatchObject({ workoutName: 'Clubweek 1' });
      for (const id of [ONLY, YOUTH]) expect((await get('academy/segments', `athleteId=${id}&date=${DAY()}&verdict=1&bands=1`)).body.verdict?.status, NAMES[id]).toBe('graded');
    });

    it.each(['auto', 'garmin_workout', 'apple_workout', 'manual'])('a stored %s match still scores the run', async (method) => {
      store(ONLY, clubLast, method);
      expect(await summary(ONLY)).toMatchObject({ status: 'graded' });
      expect(await matched(ONLY)).toMatchObject({ weeklyPlanId: clubLast, matchMethod: method });
    });

    it.each(['auto', 'garmin_workout', 'apple_workout', 'manual'])('a sync after their coach wrote that week late: the run stays on its %s match, the others get the new week', async (method) => {
      store(ONLY, clubLast, method);
      const before = { ...ties()[0] };
      const next = run(ONLY, at(LAST, 2));
      const own = plan(ONLY, LAST, 'Later');
      await matchAll(ONLY);
      await matchAll(ONLY);
      expect(ties().filter((m) => m.activity_id === runs[ONLY])).toEqual([before]);
      expect(ties().filter((m) => m.activity_id === next)).toMatchObject([{ weekly_plan_id: own }]);
      expect(await summary(ONLY)).toMatchObject({ status: 'graded' });
    });

    it('an older week written late: nothing in it is touched', async () => {
      const OLD = addDaysToDateStr(WEEK, -21);
      const club = plan(null, OLD, 'Clubweek');
      const old = run(ONLY, at(OLD, 1));
      ties().push({ id: uid(), activity_id: old, athlete_id: ONLY, weekly_plan_id: club, workout_key: 'day-1-part-1-single', group_number: 1, match_method: 'garmin_workout', score: 100 });
      const before = { ...ties()[0] };
      plan(ONLY, OLD, 'Later');
      await matchAll(ONLY);
      expect(ties().filter((m) => m.activity_id === old)).toEqual([before]);
    });

    it('the coach\'s list counts the club\'s sessions, and a failed read of who is in which pack takes no score away', async () => {
      expect(of((await get('academy/members', `weekStart=${LAST}`)).body.members as Array<{ athleteId: string }>, ONLY)).toMatchObject({ plannedCount: 5 });
      store(ONLY, clubLast, 'garmin_workout');
      failing = 'athlete_pack_history';
      expect(await summary(ONLY)).toMatchObject({ status: 'graded' });
    });
  });

  it('the week the rule starts with follows it, whatever the weeks before it keep', async () => {
    ruleFrom = WEEK;
    const mine = run(ONLY, WEEK);
    const theirs = run(BOTH, WEEK);
    const out = await feed([mine, theirs, runs[ONLY]]);
    expect(out.has(mine)).toBe(false);
    expect(out.has(theirs)).toBe(true);
    expect(out.has(runs[ONLY])).toBe(true);
    await matchAll(ONLY);
    expect(db.tables.activity_plan_matches.map((m) => m.activity_id)).toEqual([runs[ONLY]]);
  });

  it('from the rule on, a watch\'s own match to the club week stays stored and does not score', async () => {
    store(ONLY, clubLast, 'garmin_workout');
    expect(await summary(ONLY)).toMatchObject({ status: 'unplanned' });
    expect(await matched(ONLY)).toBeNull();
    expect(db.tables.activity_plan_matches).toMatchObject([{ weekly_plan_id: clubLast, match_method: 'garmin_workout' }]);
    // Their coach writes the week: a run holds one match, so it moves to that one, as any derived match does.
    const own = plan(ONLY, LAST, 'Later');
    await matchAll(ONLY);
    expect(db.tables.activity_plan_matches).toMatchObject([{ weekly_plan_id: own }]);
  });

  it('the coach\'s roster and graded weeks: no missed sessions for them, the club week for the packs', async () => {
    const { computeRoster } = await import('@/lib/coach/roster-server');
    const { loadGradedWeeks } = await import('@/lib/coach/graded-weeks-server');
    const { createServerClient } = await import('@/lib/supabase/server');
    const graded = await loadGradedWeeks(createServerClient(), { weeks: [LAST], runsTo: TODAY, scope: null });
    const week0 = (id: string) => graded.find((r) => r.id === id)!.weeks[0].adh;
    for (const id of [ONLY, YOUTH]) expect(week0(id)).toMatchObject({ plannedCount: 0 });
    expect(week0(ONLY).unmatched).toHaveLength(1);
    for (const id of [BOTH, OWN, LEFT, CLUBBER]) expect(week0(id), NAMES[id]).toMatchObject({ plannedCount: 5, completedCount: 1 });
    const roster = await computeRoster(createServerClient(), { week: LAST });
    const missed = (id: string) => (roster.runners.find((r) => r.id === id) as { missedRun: number }).missedRun;
    expect(missed(ONLY)).toBe(0);
    for (const id of [BOTH, OWN, CLUBBER]) expect(missed(id), NAMES[id]).toBeGreaterThan(0);
    failing = 'own';
    await expect(computeRoster(createServerClient(), { week: LAST })).rejects.toBeTruthy();
    await expect(loadGradedWeeks(createServerClient(), { weeks: [LAST], runsTo: TODAY, scope: null })).rejects.toBeTruthy();
  });
});

describe('the trainee\u2019s own screens: no club week, and nothing in its place', () => {
  const monday = () => at(LAST, 1);
  beforeEach(() => {
    // Clear packs, so that only "whose week is it" can empty a screen.
    db.tables.groups[0].pace_profile = { marathonGoal: 'SUB 2:30' };
    db.tables.groups.push(
      { id: uid(), name: 'Group 2', coach_id: COACH_ID, pace_profile: { marathonGoal: 'SUB 2:35' } },
      { id: uid(), name: 'Group 3', coach_id: COACH_ID, pace_profile: { marathonGoal: 'SUB 2:45' } },
    );
  });

  it('home: no workouts and no planned km, and their runs are still in the chart', async () => {
    const home = async (id: string) => (await get('academy/me', `athleteId=${id}&weekStart=${LAST}`)).body;
    for (const id of [ONLY, YOUTH]) {
      const body = await home(id);
      // Their own run stands by itself, as one no workout claimed (a463fe4b9).
      expect(body.week, NAMES[id]).toEqual({ plannedCount: 0, completedCount: 0, workouts: [], unplanned: [{ activityId: expect.any(String), date: expect.any(String), distanceM: 10000 }] });
      expect(body.km, NAMES[id]).toMatchObject({ plannedKm: 0 });
      expect(body.km.weeks.find((w: { weekStart: string }) => w.weekStart === LAST), NAMES[id]).toMatchObject({ km: 10, plannedKm: 0 });
    }
    for (const id of [BOTH, OWN, LEFT]) expect((await home(id)).week.workouts, NAMES[id]).toHaveLength(5);
  });

  it('week story: no plan score when nothing was planned; a week that was planned keeps its score', async () => {
    const { loadWeekStory } = await import('@/lib/week-story/server');
    const { createServerClient } = await import('@/lib/supabase/server');
    const story = async (id: string) => (await loadWeekStory(createServerClient(), id, WEEK, 10))!;
    for (const id of [ONLY, YOUTH]) expect((await story(id)).academy, NAMES[id]).toMatchObject({ score: null });
    for (const id of [BOTH, OWN]) expect((await story(id)).academy!.score, NAMES[id]).toBeGreaterThan(0);
    // Planned, and nothing run on a planned day: that 0 is a real one.
    db.tables.athlete_activities.find((a) => a.id === runs[OWN])!.start_time = `${at(LAST, 6)}T06:00:00Z`;
    expect((await story(OWN)).academy).toMatchObject({ score: 0 });
  });

  it('month: no planned day; the workout of a day: there is none', async () => {
    const month = monday().slice(0, 7);
    const days = async (id: string) => (await get('academy/month', `athleteId=${id}&month=${month}`)).body;
    expect((await days(ONLY)).summary).toMatchObject({ done: 0, planned: 0 });
    expect((await days(ONLY)).days.every((d: { color: string | null }) => d.color === null)).toBe(true);
    expect((await days(BOTH)).summary.planned).toBeGreaterThan(0);
    expect((await get('academy/workout', `athleteId=${ONLY}&date=${monday()}`)).status).toBe(404);
    expect((await get('academy/workout', `athleteId=${BOTH}&date=${monday()}`)).status).toBe(200);
  });

  it('planned load: none', async () => {
    const { plannedLoads } = await import('@/lib/academy/load-server');
    const planned = async (id: string) => (await plannedLoads(db.client as never, id, [LAST, WEEK], 300)).byWeek;
    expect(await planned(ONLY)).toEqual({});
    expect(await planned(YOUTH)).toEqual({});
    expect(Object.keys(await planned(LEFT))).toEqual([LAST]);
    for (const id of [BOTH, OWN]) expect(Object.keys(await planned(id)), NAMES[id]).toHaveLength(2);
  });
});

describe('R2-07: the profile\'s target follows the same rule', () => {
  const sb = async () => (await import('@/lib/supabase/server')).createServerClient();

  it('"X of Y km": no target for them, the club\'s or their own for everybody else', async () => {
    const { planBreakdownFor } = await import('@/lib/week-story/server');
    for (const id of [ONLY, YOUTH]) expect(await planBreakdownFor(await sb() as never, id, LAST, { isStaff: true }), NAMES[id]).toBeNull();
    for (const id of [BOTH, OWN, LEFT, CLUBBER]) expect(await planBreakdownFor(await sb() as never, id, LAST, { isStaff: true }), NAMES[id]).toMatchObject({ weekTotalMax: 50 });
    failing = 'own'; // one read of both, by `or`
    await expect(planBreakdownFor(await sb() as never, BOTH, LAST, { isStaff: true })).rejects.toBeTruthy();
    failing = 'athlete_pack_history'; // in a pack that week, in none today: not read is not "no plan"
    await expect(planBreakdownFor(await sb() as never, LEFT, LAST, { isStaff: true })).rejects.toBeTruthy();
  });

  it('the weekly km chart: a band only over the weeks that were theirs', async () => {
    const { fetchWeekTargets } = await import('@/lib/plans/week-target-history');
    const weeks = async (id: string) => [...(await fetchWeekTargets(await sb(), COACH_ID, [LAST, WEEK], id)).keys()].sort();
    for (const id of [ONLY, YOUTH]) expect(await weeks(id), NAMES[id]).toEqual([]);
    for (const id of [BOTH, OWN, CLUBBER]) expect(await weeks(id), NAMES[id]).toEqual([LAST, WEEK]);
    expect(await weeks(LEFT)).toEqual([LAST]);
    failing = 'athletes';
    expect(await weeks(ONLY)).toEqual([]);
    expect(await weeks(OWN)).toEqual([LAST, WEEK]);
  });
});

// Every reader of S37 in one place (clubWeekReaders.test.ts has the list): last week had begun before the rule.
describe.each([['before the rule\'s first week', WEEK], ['with no first week set', null]])('every reader, a week %s: they have what a runner of a pack has', (_when, from) => {
  beforeEach(() => {
    ruleFrom = from;
    // Clear packs, so that only "whose week is it" can empty an answer.
    db.tables.groups[0].pace_profile = { marathonGoal: 'SUB 2:30' };
    db.tables.groups.push(...['SUB 2:35', 'SUB 2:45'].map((marathonGoal, i) => ({ id: uid(), name: `Group ${i + 2}`, coach_id: COACH_ID, pace_profile: { marathonGoal } })));
  });
  const sb = async () => (await import('@/lib/supabase/server')).createServerClient();
  const WHO = [ONLY, YOUTH, BOTH];

  it('the coach\'s roster, graded weeks, queue and trends', async () => {
    const { computeRoster } = await import('@/lib/coach/roster-server');
    const { loadGradedWeeks } = await import('@/lib/coach/graded-weeks-server');
    const graded = await loadGradedWeeks(await sb(), { weeks: [LAST], runsTo: TODAY, scope: null });
    const roster = await computeRoster(await sb(), { week: LAST });
    const { rows } = (await get('academy/queue', `weekStart=${LAST}`)).body;
    for (const id of WHO) {
      expect(graded.find((r) => r.id === id)!.weeks[0].adh, NAMES[id]).toMatchObject({ plannedCount: 5, completedCount: 1 });
      expect((roster.runners.find((r) => r.id === id) as { missedRun: number }).missedRun, NAMES[id]).toBeGreaterThan(0);
      expect(of(rows, id), NAMES[id]).toMatchObject({ plannedCount: 5, missedCount: 4 });
    }
    const last = (await get('academy/trends', 'weeks=2')).body.weeks.find((w: { weekStart: string }) => w.weekStart === LAST);
    expect(last.completionRate).toBeCloseTo(1 / 5);
  });

  it('the week story, the month, the planned load and the km targets', async () => {
    const { loadWeekStory, planBreakdownFor } = await import('@/lib/week-story/server');
    const { plannedLoads } = await import('@/lib/academy/load-server');
    const { fetchWeekTargets } = await import('@/lib/plans/week-target-history');
    for (const id of WHO) {
      expect((await loadWeekStory(await sb(), id, WEEK, 10))!.academy!.score, NAMES[id]).toBeGreaterThan(0);
      expect(await planBreakdownFor(await sb() as never, id, LAST, { isStaff: true }), NAMES[id]).toMatchObject({ weekTotalMax: 50 });
      expect((await get('academy/month', `athleteId=${id}&month=${at(LAST, 1).slice(0, 7)}`)).body.summary.planned, NAMES[id]).toBeGreaterThan(0);
      expect(Object.keys((await plannedLoads(db.client as never, id, [LAST], 300)).byWeek), NAMES[id]).toEqual([LAST]);
      expect([...(await fetchWeekTargets(await sb(), COACH_ID, [LAST], id)).keys()], NAMES[id]).toEqual([LAST]);
    }
  });

  it('planned load with the youth list unread: an old week keeps its load, a week that follows the rule has none and says so', async () => {
    const { plannedLoads } = await import('@/lib/academy/load-server');
    const { failingReads, filtersBy } = await import('./helpers/failing-reads');
    const client = failingReads(db.client, (t, c) => t === 'athletes' && filtersBy(c, 'eq', 'is_youth'));
    const unread = vi.fn();
    const ask = async () => Object.keys((await plannedLoads(client as never, BOTH, [LAST], 300, unread)).byWeek);
    expect(await ask()).toEqual([LAST]);
    expect(unread).not.toHaveBeenCalled();
    ruleFrom = ALWAYS;
    expect(await ask()).toEqual([]);
    expect(unread).toHaveBeenCalled();
  });
});

describe('A-03: a trainee who joined in the middle of the week', () => {
  it('has missed nothing from the days before, in a list; their own board still has those days', async () => {
    const { computeAcademyWeekAdherence } = await import('@/lib/academy/report');
    const days = async (o = {}) => Object.fromEntries((await computeAcademyWeekAdherence({ weekStart: LAST, ...o })).athletes
      .map((a) => [NAMES[a.athleteId], a.week.workouts.map((w) => w.date)]));
    const all = [0, 1, 2, 3, 4].map((d) => at(LAST, d));
    for (const id of [OWN, BOTH]) db.tables.athletes.find((a) => a.id === id)!.academy_joined_on = at(LAST, 3);
    expect(await days()).toMatchObject({ Own: all.slice(3), Both: all.slice(3), Left: all });
    expect(await days({ onlyAthleteIds: [OWN] })).toEqual({ Own: all.slice(3) });
    expect(await days({ onlyAthleteId: OWN })).toEqual({ Own: all });
  });
});

describe('week board: the runs of a trainee with no week of their own, while the engine still grades by the club week', () => {
  type Loose = { activityId: string; date: string; distanceM: number | null; durationSec: number | null; load: number | null };
  type Board = { workouts: Array<{ date: string; activityId?: string | null; sameDay?: Array<{ activityId?: string | null }> }>; unplanned: Loose[]; totals: { doneKm: number; doneCount: number; doneSec: number; plannedKm: number; plannedCount: number } };
  const board = async (id: string, weekStart = LAST) => (await get('academy/week-board', `athleteId=${id}&weekStart=${weekStart}`)).body as Board;
  /** Every place of the answer that shows this run. */
  const shows = (b: Board, id: string) => [...b.workouts.flatMap((w) => [w, ...(w.sameDay ?? [])]), ...b.unplanned].filter((x) => x.activityId === id).length;
  beforeEach(() => { ruleFrom = null; });

  it('a run on the day of a club workout is there, with everything a run beside the plan has, and its km and time', async () => {
    const b = await board(ONLY);
    expect(b.workouts).toEqual([]);
    expect(b.unplanned).toEqual([{ activityId: runs[ONLY], date: at(LAST, 1), distanceM: 10000, durationSec: 3000, load: b.unplanned[0]?.load }]);
    expect(b.unplanned[0].load === null || Number.isInteger(b.unplanned[0].load)).toBe(true);
    expect(b.totals).toMatchObject({ doneKm: 10, doneSec: 3000, doneCount: 0, plannedKm: 0, plannedCount: 0 });
  });

  it('with runs no workout took: each once, by date, and the km once', async () => {
    const rest = run(ONLY, at(LAST, 5), 7000);      // no club workout that day
    const second = run(ONLY, at(LAST, 1), 3000);    // the second run of the Monday
    const sunday = run(ONLY, at(LAST, 0), 9000);
    const b = await board(ONLY);
    expect(b.unplanned.map((u) => u.date)).toEqual([0, 1, 1, 5].map((d) => at(LAST, d)));
    expect(b.unplanned.map((u) => u.activityId).sort()).toEqual([runs[ONLY], rest, second, sunday].sort());
    expect(b.totals).toMatchObject({ doneKm: 29, doneSec: 8700, plannedCount: 0, doneCount: 0 });
  });

  it('a run matched to a club workout of another day is there once, on the day it was run', async () => {
    db.tables.activity_plan_matches.push({ id: uid(), athlete_id: ONLY, weekly_plan_id: clubLast, workout_key: 'day-3-part-1-single', activity_id: runs[ONLY], match_method: 'manual' });
    const b = await board(ONLY);
    expect(b.unplanned.map((u) => [u.activityId, u.date])).toEqual([[runs[ONLY], at(LAST, 1)]]);
    expect(b.totals.doneKm).toBe(10);
  });

  it('a pack, or a week of their own: the run is in its workout and nowhere else', async () => {
    for (const id of [BOTH, OWN]) {
      const extra = run(id, at(LAST, 5), 7000);
      const b = await board(id);
      expect(b.workouts).toHaveLength(5);
      expect(b.workouts.find((w) => w.date === at(LAST, 1))?.activityId).toBe(runs[id]);
      expect([shows(b, runs[id]), shows(b, extra)]).toEqual([1, 1]);
      expect(b.unplanned.map((u) => u.activityId)).toEqual([extra]);
      expect(b.totals).toMatchObject({ doneKm: 17, doneCount: 1, plannedCount: 5 });
    }
  });

  it('the pack was left since: the week they were in one is empty here, and its run is there', async () => {
    ruleFrom = ALWAYS;
    const b = await board(LEFT);
    expect(b.workouts).toEqual([]);
    expect(b.unplanned.map((u) => u.activityId)).toEqual([runs[LEFT]]);
    expect(b.totals.doneKm).toBe(10);
  });

  it('once the engine itself leaves the club week out: the same answer', async () => {
    const before = await board(ONLY);
    ruleFrom = ALWAYS;
    expect(await board(ONLY)).toEqual(before);
  });
});

describe('month: a trainee with no pack and no week of their own, while the engine still grades by the club week', () => {
  type Month = { days: Array<{ date: string; color: string | null; ran?: true }>; summary: { done: number; planned: number; km: number; missed: number } };
  const month = async (id: string) => (await get('academy/month', `athleteId=${id}&month=${at(LAST, 1).slice(0, 7)}`)).body as Month;
  const turn = (enabled: boolean) => db.tables.feature_enablements.push({ id: uid(), feature: 'month_no_club_week', scope_type: 'club', scope_id: CLUB_SCOPE_ID, enabled });
  beforeEach(() => { ruleFrom = null; });

  it('off: the answer is as it was', async () => {
    const m = await month(ONLY);
    expect(m.days.find((d) => d.date === at(LAST, 1))?.color).toBe('green');
    expect(m.summary.missed).toBeGreaterThan(0);
  });

  it('on: nothing done, missed or planned, and the run is there with its km', async () => {
    const before = await month(ONLY);
    const extra = at(LAST, 1).slice(0, 7) === at(LAST, 5).slice(0, 7) ? at(LAST, 5) : null;
    if (extra) run(ONLY, extra, 7000);
    turn(true);
    const m = await month(ONLY);
    expect(m.days.every((d) => d.color === null)).toBe(true);
    expect(m.days.filter((d) => d.ran).map((d) => d.date)).toEqual([at(LAST, 1), ...(extra ? [extra] : [])]);
    expect(m.summary).toMatchObject({ done: 0, planned: 0, missed: 0, km: before.summary.km + (extra ? 7 : 0) });
  });

  it('on: a pack or an own week: the same answer, byte for byte', async () => {
    const all = async () => { const out: string[] = []; for (const id of [BOTH, OWN, CLUBBER, YOUTH]) out.push(JSON.stringify(await month(id))); return out; };
    const before = await all();
    turn(true);
    expect(await all()).toEqual(before);
    const only = JSON.stringify(await month(ONLY));
    ruleFrom = ALWAYS;
    expect(JSON.stringify(await month(ONLY))).toBe(only);
  });
});
