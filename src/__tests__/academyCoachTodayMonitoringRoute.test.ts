import { beforeEach, describe, expect, it, vi } from 'vitest';
import { planWeekStartOf } from '@/lib/utils';
import { DAY_REPORT_BACK, DID_NOT_RUN } from '@/lib/feedback/day-report';
import { createMemoryDb, uid } from './helpers/memory-db';
import { failingReads } from './helpers/failing-reads';

/**
 * GET /api/academy/coach-today — monitoring step 1 (flag academy_monitoring_v1): the `rpeHigh` and
 * `newPain` reasons, only with the flag on, only for trainees inside the caller's pain scope, and
 * without stamping anything read or seen. The grading engine is mocked (it has its own tests).
 */

const COACH = uid();
const MINE = uid();
const OTHER = uid();

const israelDay = (offset = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' })
  .format(new Date(Date.now() + offset * 86_400_000));
// Noon UTC of an Israel day: the same Israel day.
const at = (offset: number) => `${israelDay(offset)}T10:00:00Z`;

const caller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: () => caller() }));
vi.mock('@/lib/academy/pairing-server', () => ({ visibleTraineeIds: async () => new Set([MINE, OTHER]) }));
vi.mock('@/lib/academy/book-server', () => ({ allAcademyTraineeIds: async () => [MINE, OTHER] }));
vi.mock('@/lib/academy/report', () => ({
  computeAcademyWeekAdherence: async (o: { weekStart: string }) => (failWeek(o.weekStart) ? Promise.reject(new Error('timeout')) : {
    athletes: [MINE, OTHER].map((id, i) => ({ athleteId: id, name: i ? 'Ziv' : 'Aviv', week: { workouts, ...(loose ? { unmatched: loose } : {}) } })),
  }),
}));
let workouts: unknown[] = [];
let loose: unknown[] | null = null;
let failWeek: (weekStart: string) => boolean = () => false;
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => failingReads(db.client, (t) => t === failTable) }));
let failTable: string | null = null;
let monitoringOn = false;
let runsOn = false;
vi.mock('@/lib/features/server', async (orig) => ({
  ...(await orig<typeof import('@/lib/features/server')>()),
  isFeatureEnabled: async (key: string) => (key === 'academy_monitoring_v1' && monitoringOn) || (key === 'coach_runs_without_plan' && runsOn),
}));
// The caller's pain scope: their own trainee only (OTHER stands for one outside it).
vi.mock('@/lib/feedback/pain-server', async (orig) => ({
  ...(await orig<typeof import('@/lib/feedback/pain-server')>()),
  runnersCallerSeesAsStaff: async (_db: unknown, _c: unknown, ids: string[]) => new Set(ids.filter(id => id === MINE)),
}));

const { GET } = await import('@/app/api/academy/coach-today/route');
const get = async () => (await GET(new Request('http://x/api/academy/coach-today'))).json();

const SCHEMA: Record<string, string[]> = {
  workout_feedback: ['athlete_id', 'garmin_activity_id', 'created_at', 'feel', 'difficulty', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'coach_reply'],
  athletes: ['id', 'avatar_url', 'phone', 'is_academy', 'availability', 'availability_set_by', 'availability_since', 'academy_pause_reason'],
  academy_trainee_reports: ['athlete_id', 'workout_date', 'rpe', 'pain', 'pain_area', 'pain_level', 'read_at'],
  pain_reports: ['id', 'athlete_id', 'created_at', 'area', 'side', 'severity', 'effect', 'status', 'seen_at'],
};

beforeEach(() => {
  monitoringOn = false;
  runsOn = false;
  loose = null;
  failWeek = () => false;
  failTable = null;
  workouts = [];
  caller.mockResolvedValue({ denied: null, caller: { athleteId: COACH, isStaff: true, isSuperUser: false, role: 'academy_coach', roles: ['academy_coach'] } });
  db = createMemoryDb({ schema: SCHEMA });
  db.tables.athletes.push({ id: MINE, avatar_url: null, phone: null, is_academy: true }, { id: OTHER, avatar_url: null, phone: null, is_academy: true });
  for (const id of [MINE, OTHER]) {
    db.tables.academy_trainee_reports.push(
      { athlete_id: id, workout_date: israelDay(-1), rpe: 9, pain: false, pain_area: null, pain_level: null, read_at: null },
      { athlete_id: id, workout_date: israelDay(-3), rpe: 10, pain: false, pain_area: null, pain_level: null, read_at: null },
    );
    db.tables.pain_reports.push({ id: uid(), athlete_id: id, created_at: at(-2), area: 'knee', side: 'left', severity: 7, effect: 'altered', status: 'open', seen_at: null });
  }
});

const kinds = (body: { trainees: Array<{ athleteId: string; reasons: Array<{ kind: string }> }> }, id: string) =>
  body.trainees.find(t => t.athleteId === id)!.reasons.map(r => r.kind);

describe('coach-today monitoring reasons', () => {
  it('flag off: neither reason, and neither table is read', async () => {
    const body = await get();
    expect(kinds(body, MINE)).toEqual([]);
    expect(db.log.some(l => l.table === 'academy_trainee_reports' || l.table === 'pain_reports')).toBe(false);
  });

  it('flag on: rpeHigh and newPain for a trainee in scope', async () => {
    monitoringOn = true;
    const body = await get();
    const mine = body.trainees.find((t: { athleteId: string }) => t.athleteId === MINE);
    expect(mine.reasons).toEqual(expect.arrayContaining([
      { kind: 'rpeHigh', count: 2, dates: [israelDay(-3), israelDay(-1)], max: 10 },
      { kind: 'newPain', count: 1, area: 'knee', severity: 7, at: at(-2) },
    ]));
  });

  it('flag on: nothing for a trainee outside the pain scope', async () => {
    monitoringOn = true;
    expect(kinds(await get(), OTHER)).toEqual([]);
  });

  it('stamps nothing read or seen', async () => {
    monitoringOn = true;
    await get();
    expect(db.log.some(l => l.op !== 'select')).toBe(false);
  });
});

describe('"I did not run today" (lib/feedback/day-report)', () => {
  const answered = (o: object) => db.tables.workout_feedback.push({ athlete_id: MINE, garmin_activity_id: null, feel: null, difficulty: null, pain: null, pain_detail: null, wants_feedback: null, comment: null, coach_reply: null, ...o });
  it.each([DID_NOT_RUN, DAY_REPORT_BACK])('%s: the board is the one from before it: the last effort, the pain and the events', async (words) => {
    answered({ garmin_activity_id: 5, created_at: at(-2), feel: 1, difficulty: 8, pain: true, pain_detail: 'knee' });
    const before = await get();
    const mine = (b: { trainees: Array<{ athleteId: string }> }) => b.trainees.find((t) => t.athleteId === MINE);
    expect(mine(before)).toMatchObject({ lastFeel: { feel: 1, difficulty: 8 } });
    expect(before.events).toMatchObject([{ athleteId: MINE, kind: 'pain', text: 'knee' }]);
    answered({ created_at: at(0), comment: words });
    expect(await get()).toEqual(before);
  });
  it('other words about no run, and an answer with no words, stay', async () => {
    answered({ created_at: at(-1), comment: 'words' }); answered({ created_at: at(-2), feel: 3 }); answered({ garmin_activity_id: 5, created_at: at(-3), comment: DID_NOT_RUN });
    expect((await get()).events.map((e: { text: string | null }) => e.text)).toEqual(['words', null, DID_NOT_RUN]);
  });
});

describe('runs with no planned workout (`coach_runs_without_plan`)', () => {
  const free = (id: string, offset: number) => ({ id, date: israelDay(offset), distance: 7200, duration: 2500, movingDuration: 2400, averagePace: 333, averageHr: 148 });
  beforeEach(() => { loose = [free('r-today', 0), free('r-two', -2), free('r-old', -9)]; });

  it('off: the answer has neither field', async () => {
    const body = await get();
    expect(body).not.toHaveProperty('runsWithoutPlan');
    for (const t of body.trainees) expect(t.today).not.toHaveProperty('unplanned');
  });

  it('on: today\'s run is on the row, the last seven days are in the list once each, and all the rest is as it was', async () => {
    const before = await get();
    runsOn = true;
    const { runsWithoutPlan, ...body } = await get();
    const figures = { distanceM: 7200, durationSec: 2400, pace: 333, hr: 148 };
    for (const t of body.trainees) expect(t.today.unplanned).toEqual([{ activityId: 'r-today', ...figures }]);
    expect(runsWithoutPlan.map((r: { name: string; activityId: string }) => [r.name, r.activityId]))
      .toEqual([['Aviv', 'r-today'], ['Ziv', 'r-today'], ['Aviv', 'r-two'], ['Ziv', 'r-two']]);
    expect(runsWithoutPlan[0]).toEqual({ athleteId: MINE, name: 'Aviv', date: israelDay(0), activityId: 'r-today', ...figures });
    for (const t of body.trainees) delete t.today.unplanned;
    expect(body).toEqual(before);
  });

  it('on: a run that a planned workout took is not in it', async () => {
    runsOn = true;
    workouts = [{ date: israelDay(0), name: 'Run', completed: true, actual: free('r-today', 0), score: 0, pace: { status: 'unknown' }, distance: {}, duration: {}, planned: { date: israelDay(0), name: 'Run', durationSec: 2400, distanceMin: 7000, distanceMax: 7000 } }];
    const body = await get();
    expect(body.trainees[0].today).not.toHaveProperty('unplanned');
    expect(body.runsWithoutPlan.some((r: { activityId: string }) => r.activityId === 'r-today')).toBe(false);
  });
});

describe('a list that could not be read', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); monitoringOn = true; });

  it.each([
    ['workout_feedback', ['feedback'], ['rpeHigh', 'newPain']],
    ['academy_trainee_reports', ['effort'], ['newPain']],
    ['pain_reports', ['pain'], ['rpeHigh']],
  ])('%s: named, and the other reasons stand', async (table, missing, left) => {
    failTable = table;
    const body = await get();
    expect(body.missing).toEqual(missing);
    expect([...kinds(body, MINE)].sort()).toEqual([...left].sort());
  });

  it('who is in the pain scope: neither effort nor pain is known', async () => {
    failTable = 'athletes';
    expect((await get()).missing.sort()).toEqual(['contact', 'effort', 'pain']);
  });
});

describe('a week that could not be read', () => {
  const thisWeek = planWeekStartOf(israelDay());
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it('last week: the board stands and says so', async () => {
    expect((await get()).missing).toBeUndefined();
    failWeek = (w) => w < thisWeek;
    const body = await get();
    expect(body.trainees).toHaveLength(2);
    expect(body.missing).toEqual(['lastWeek']);
  });

  it('this week: an error, not a board of people who did nothing', async () => {
    failWeek = (w) => w === thisWeek;
    const res = await GET(new Request('http://x/api/academy/coach-today'));
    expect(res.status).toBe(500);
  });
});

describe('missed in a row, and who came back from an injury', () => {
  // Both weeks answer with the same sessions, so only this week's are given.
  beforeEach(() => {
    failWeek = (w) => w !== planWeekStartOf(israelDay());
    vi.spyOn(console, 'error').mockImplementation(() => {});
    workouts = [-4, -3, -2, -1].map((n) => ({
      date: israelDay(n), name: 'Run', completed: false, actual: null, score: 0,
      planned: { date: israelDay(n), name: 'Run', distanceMin: 8000, distanceMax: 8000, durationSec: 2400 },
    }));
  });
  const streaks = async () => (await get()).trainees.map((t: { athleteId: string; reasons: unknown[] }) => [t.athleteId, t.reasons]);

  it('counts from the day they came back; the date itself is not sent', async () => {
    Object.assign(db.tables.athletes[0], { availability: 'active', availability_since: at(-2) });
    Object.assign(db.tables.athletes[1], { availability: 'injured', availability_since: at(-2) }); // still out: as before
    expect(new Map(await streaks())).toEqual(new Map([[MINE, [{ kind: 'missedStreak', count: 2 }]], [OTHER, [{ kind: 'missedStreak', count: 4 }]]]));
    expect(JSON.stringify(await get())).not.toContain('availability');
  });
  it('never changed it, or it could not be read: the streaks as before', async () => {
    const before = new Map([MINE, OTHER].map((id) => [id, [{ kind: 'missedStreak', count: 4 }]]));
    expect(new Map(await streaks())).toEqual(before);
    Object.assign(db.tables.athletes[0], { availability: 'active', availability_since: at(-2) });
    failTable = 'athletes';
    expect(new Map(await streaks())).toEqual(before);
  });
});

describe('a break with days', () => {
  it('comes with its days and kind; read badly, it is said and nobody is called active', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const [from, until] = [israelDay(-1), israelDay(3)];
    Object.assign(db.tables.athletes[0], { availability: 'paused', academy_pause_reason: JSON.stringify({ break: 'mild_illness', from, until }) });
    const body = await get();
    expect(body.trainees.find((t: { athleteId: string }) => t.athleteId === MINE)).toMatchObject({ availability: 'paused', availabilityFrom: from, availabilityUntil: until, breakType: 'mild_illness' });
    expect(body.trainees.find((t: { athleteId: string }) => t.athleteId === OTHER)).not.toHaveProperty('availability');
    expect(body).not.toHaveProperty('availabilityUnread');
    failTable = 'athletes';
    const failed = await get();
    expect(failed.availabilityUnread).toBe(true);
    expect(JSON.stringify(failed.trainees)).not.toContain('availability');
  });
});
