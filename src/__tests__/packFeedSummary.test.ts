import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { IOS_CONTRACT, expectIosContract } from './helpers/ios-contract';
import { COACH_ID } from '@/lib/constants';
import { validate } from '@/lib/contracts/json-schema';

/**
 * Feed v5, pack first: GET /api/packs/:id/feed-summary (docs/contracts/feed-v5-pack.md).
 * The real route, the real grader and the real world rules over an in-memory database; only
 * the session is stubbed. One describe per privacy rule, then the numbers and the query count.
 */

const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'coach_id', 'name', 'group_id', 'created_at', 'status', 'approved', 'role', 'extra_roles', 'availability', 'default_hidden_fields', 'is_test_account', 'is_youth', 'is_academy'],
  groups: ['id', 'name', 'coach_id', 'pace_profile'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'created_at', 'status'],
  day_sessions: ['session_date', 'title', 'pack_paces', 'published_at'],
  athlete_activities: ['id', 'athlete_id', 'activity_type', 'start_time', 'distance', 'duration', 'moving_duration', 'average_pace', 'source', 'laps', 'executed_workout'],
  feed_items: ['activity_id', 'payload', 'visibility', 'deleted_at'],
  activity_plan_matches: ['activity_id', 'workout_key', 'group_number', 'ran_lane', 'resolved_lane', 'lane_source'],
  athlete_pack_history: ['athlete_id', 'group_id', 'from_date', 'created_at'],
  pack_attendance: ['athlete_id', 'session_date', 'pack_id', 'status', 'source'],
  academy_settings: ['coach_id', 'settings'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
};
let mem = createMemoryDb({ schema: SCHEMA });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));

let caller: Record<string, unknown> | null = null;
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<object>()),
  resolveVerifiedCaller: async () => (caller ? { denied: null, caller } : { denied: Response.json({ error: 'auth' }, { status: 401 }), caller: {} }),
}));

vi.useFakeTimers({ toFake: ['Date'] });
afterAll(() => { vi.useRealTimers(); });
/** Tuesday 22.12.2026, 20:10 in Israel. */
const TUESDAY = new Date('2026-12-22T18:10:00Z');

const { GET } = await import('@/app/api/packs/[id]/feed-summary/route');
const { clearYouthCache } = await import('@/lib/youth/world');
const { FEATURES } = await import('@/lib/features/flags');
const F = await import('@/lib/packs/feed-summary');

const uuid = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PACK = uuid(9001);
const OTHER = uuid(9002);
const DEMO = uuid(9003);
const YOUTH_PACK = uuid(9004);
const A = Array.from({ length: 12 }, (_, i) => uuid(i + 1));
const STRANGER = uuid(100);
const COACH = uuid(200);

const as = (athleteId: string | null, isStaff = false) => ({ athleteId, isStaff, isSuperUser: false, role: isStaff ? 'coach' : 'runner' });
const athlete = (id: string, over: Record<string, unknown> = {}) => ({
  id, coach_id: COACH_ID, name: `Secret ${id.slice(-4)}`, group_id: PACK, created_at: '2025-01-01T00:00:00Z', status: 'active', approved: true,
  role: 'runner', extra_roles: [], availability: 'active', default_hidden_fields: [], is_test_account: false, is_youth: false, ...over,
});
/** 10 km at one pace, which the grader scores off the run's own average. */
const steady = (dayOfWeek: number, over: Record<string, unknown> = {}) => ({
  dayOfWeek, name: '10 ק״מ רצף', distanceMinKm: 10, distanceMaxKm: 10,
  steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 10000, targetType: 'pace', targetPaceMinPerKm: 280, targetPaceMaxPerKm: 285, group2Pace: { min: 300, max: 305 }, group3Pace: { min: 320, max: 325 } }],
  ...over,
});
const plan = (week: string, over: Record<string, unknown> = {}) => ({
  id: `plan-${week}`, coach_id: COACH_ID, athlete_id: null, week_start_date: week, status: 'pushed', created_at: '2026-01-01T00:00:00Z',
  parsed_workouts: { workouts: [steady(0), steady(2), steady(4)] }, ...over,
});
let seq = 0;
/** One run: `pace` 283 is on target (100), 400 far off it. */
const run = (who: string, date: string, over: { km?: number; pace?: number; at?: string; type?: string; private?: boolean; hides?: string[] } = {}) => {
  const { km = 10, pace = 283, at = '06:00' } = over;
  const id = uuid(500000 + (seq += 1));
  mem.tables.athlete_activities.push({
    id, athlete_id: who, activity_type: over.type ?? 'running', start_time: `${date}T${at}:00Z`, distance: km * 1000, duration: km * pace,
    moving_duration: km * pace, average_pace: pace, source: 'garmin', laps: null, executed_workout: null,
  });
  mem.tables.feed_items.push({ activity_id: id, payload: { hiddenFields: over.hides ?? [] }, visibility: over.private ? 'private' : 'club', deleted_at: null });
  return id;
};
const SUN = '2026-12-20';
const MON = '2026-12-21';
const TUE = '2026-12-22';

const call = (pack = PACK, query = '') =>
  GET(new Request(`https://x.test/api/packs/${pack}/feed-summary${query}`), { params: Promise.resolve({ id: pack }) });
type Body = import('@/lib/packs/feed-summary').PackFeedSummary;
const read = async (pack = PACK, query = ''): Promise<Body> => {
  const res = await call(pack, query);
  expect(res.status).toBe(200);
  const body = await res.json();
  expectIosContract('packs.feed-summary', body);
  return body;
};
const members = (n: number, over: Record<string, unknown> = {}) => mem.tables.athletes.push(...A.slice(0, n).map((id) => athlete(id, over)));
const of = (id: string) => mem.tables.athletes.find((a) => a.id === id)!;

beforeEach(() => {
  vi.setSystemTime(TUESDAY);
  clearYouthCache();
  mem = createMemoryDb({ schema: SCHEMA });
  mem.tables.groups.push(
    { id: PACK, name: 'Group 1', coach_id: COACH_ID, pace_profile: null }, { id: OTHER, name: 'Group 2', coach_id: COACH_ID, pace_profile: null },
    { id: DEMO, name: 'Demo', coach_id: COACH_ID, pace_profile: null }, { id: YOUTH_PACK, name: 'U21', coach_id: COACH_ID, pace_profile: null },
  );
  for (const w of ['2026-11-15', '2026-11-22', '2026-11-29', '2026-12-06', '2026-12-13', SUN]) mem.tables.weekly_plans.push(plan(w));
  mem.tables.athletes.push(athlete(COACH, { role: 'coach', group_id: null }), athlete(STRANGER, { group_id: OTHER }));
  caller = as(A[0]);
});

describe('who may read', () => {
  it('signed out: the session gate, never a number', async () => {
    members(8); caller = null;
    expect((await call()).status).toBe(401);
  });

  it('own pack, another pack (כולם), staff', async () => {
    members(4);
    expect((await read()).members).toBe(4);
    caller = as(STRANGER);
    expect((await read()).mine).toBeNull();
    caller = as(COACH, true);
    expect((await read()).mine).toBeNull();
  });

  it('the כולם constant is the only thing that opens another pack', () => {
    const c = { isStaff: false, inPack: false, isYouth: false };
    expect(F.OTHER_PACKS_VISIBLE_TO_MEMBERS).toBe(true);
    expect(F.mayReadPackSummary(c, false)).toBe(false);
    expect(F.mayReadPackSummary(c, true)).toBe(true);
    expect(F.mayReadPackSummary({ ...c, inPack: true }, false)).toBe(true);
    expect(F.mayReadPackSummary({ ...c, isStaff: true }, false)).toBe(true);
  });

  it('unknown packs, bad weeks, the switch', async () => {
    members(4);
    expect((await call(uuid(7777))).status).toBe(404);
    expect((await call('nope')).status).toBe(404);
    expect((await call(PACK, '?week=2026-02-30')).status).toBe(400);
    expect((await call(PACK, '?week=2026-12-27')).status).toBe(400);
    expect(FEATURES.feed_v5_pack.defaultEnabled).toBe(true);
    mem.tables.feature_enablements.push({ feature: 'feed_v5_pack', scope_type: 'club', scope_id: '*', enabled: false });
    const off = await call();
    expect([off.status, (await off.json()).code]).toEqual([404, 'feature_off']);
  });

  it('is cached for the caller alone, and not at all when something was not read', async () => {
    members(4);
    const res = await call();
    expect(res.headers.get('cache-control')).toBe('private, max-age=60');
    expect(res.headers.get('vary')).toMatch(/authorization/i);
    expect(res.headers.get('vary')).toMatch(/x-view-as/i);
    delete (mem.tables as Record<string, unknown>).weekly_plans;
    expect((await call()).headers.get('cache-control')).toBe('private, no-store');
  });
});

describe('totals only', () => {
  it('no name, id or value of anyone, the caller included', async () => {
    members(8);
    for (const a of A.slice(0, 8)) run(a, SUN);
    for (const c of [as(A[0]), as(STRANGER), as(COACH, true)]) {
      caller = c;
      const text = JSON.stringify(await read());
      expect(text).not.toContain('Secret');
      for (const a of A) expect(text).not.toContain(a);
      for (const r of mem.tables.athlete_activities) expect(text).not.toContain(r.id);
    }
  });

  it("the caller's own accuracy is theirs, not the pack's", async () => {
    members(5);
    run(A[0], SUN, { pace: 400 });
    for (const a of A.slice(1, 5)) run(a, SUN);
    const off = (await read()).mine!.value!.pct;
    caller = as(A[1]);
    expect((await read()).mine).toEqual({ reason: null, value: { pct: 100, sessions: 1 } });
    expect(off).toBeLessThan(100);
  });
});

describe('at least 4 people behind a number, 8 behind the histogram', () => {
  it('a pack of 3: head counts stay, everything else says too_few', async () => {
    members(3);
    for (const a of A.slice(0, 3)) run(a, SUN);
    for (const c of [as(A[0]), as(COACH, true)]) {
      caller = c;
      const b = await read();
      expect(b.days[0].ran).toEqual({ reason: null, value: { count: 3, of: 3 } });
      expect(b.attendance.value).toMatchObject({ ran: 3, due: 6 });
      for (const k of ['accuracy', 'trend', 'volume', 'histogram'] as const) expect(b[k], k).toEqual({ reason: 'too_few', value: null });
    }
  });

  it('a pack of 3 says too_few before anything else, plan or no plan', async () => {
    members(3);
    mem.tables.weekly_plans.length = 0;
    expect((await read()).accuracy).toEqual({ reason: 'too_few', value: null });
  });

  it('a pack of 5 with 3 runners: the same', async () => {
    members(5);
    for (const a of A.slice(0, 3)) run(a, SUN);
    const b = await read();
    for (const k of ['accuracy', 'trend', 'volume', 'histogram'] as const) expect(b[k], k).toEqual({ reason: 'too_few', value: null });
  });

  it('4 opens the average, km and trend; 7 no histogram, 8 yes', async () => {
    members(8);
    for (const a of A.slice(0, 4)) run(a, SUN);
    const four = await read();
    expect(four.accuracy.value).toMatchObject({ pct: 100, through: MON });
    expect(four.volume.value).toMatchObject({ km: 40, runs: 4 });
    expect(four.trend.value!.points.at(-1)).toEqual({ weekStart: SUN, pct: 100, reason: null });
    expect(four.trend.value!.points[0]).toEqual({ weekStart: '2026-11-15', pct: null, reason: 'too_few' });
    for (const a of A.slice(4, 7)) run(a, SUN);
    expect((await read()).histogram).toEqual({ reason: 'too_few', value: null });
    run(A[7], SUN);
    expect((await read()).histogram.value!.bands.map((x) => x.count)).toEqual([0, 0, 0, 0, 8]);
  });
});

describe('nobody can be worked out by subtraction', () => {
  it("today's runs move no average, km or histogram", async () => {
    members(9);
    for (const a of A.slice(0, 8)) run(a, SUN);
    const before = await read();
    run(A[8], TUE, { pace: 400, km: 13 });
    const after = await read();
    expect(after.days[2].ran!.value!.count).toBe(1);
    for (const k of ['accuracy', 'trend', 'volume', 'histogram'] as const) expect(after[k], k).toEqual(before[k]);
  });

  it('one runner on a closed day waits for company, and `through` stays behind', async () => {
    members(9);
    for (const a of A.slice(0, 8)) run(a, SUN);
    const before = await read();
    // Monday alone: whoever reads both numbers would have this runner's km (and, with a session, the score).
    run(A[8], MON, { km: 17 });
    const after = await read();
    expect(after.volume.value).toMatchObject({ km: before.volume.value!.km, runs: 8, through: SUN });
    for (const a of A.slice(0, 3)) run(a, MON, { km: 5 });
    expect((await read()).volume.value).toMatchObject({ km: 80 + 17 + 15, runs: 12, through: MON });
  });

  it('any two published averages differ by 4 or more people (every prefix of a week)', () => {
    const days = Array.from({ length: 7 }, (_, i) => `2026-12-${13 + i}`);
    // Deterministic pseudo-random weeks.
    let x = 7;
    const rnd = (n: number) => { x = (x * 1103515245 + 12345) % 2147483648; return x % n; };
    for (let t = 0; t < 200; t++) {
      const cs = days.flatMap((date) => Array.from({ length: rnd(7) }, () => ({ who: `p${rnd(12)}`, date, value: rnd(101) })));
      for (const k of [F.PACK_SUMMARY_MIN, F.HISTOGRAM_MIN]) {
        const cuts = [...new Set([...F.cutsOf(cs, days, k).settled.values()])];
        let from = '';
        for (const cut of cuts) {
          expect(new Set(cs.filter((c) => c.date > from && c.date <= cut).map((c) => c.who)).size).toBeGreaterThanOrEqual(k);
          from = cut;
        }
        // What was published on an earlier day is what the finished week still says for it.
        for (let n = 1; n <= 7; n++) {
          const sofar = F.cutsOf(cs, days.slice(0, n), k);
          for (const [d, c] of sofar.settled) expect(F.cutsOf(cs, days, k).settled.get(d)).toBe(c);
        }
      }
    }
  });

  it('the change against last week compares two published numbers, or says too_few', () => {
    const week = (start: number) => Array.from({ length: 3 }, (_, i) => `2026-12-${start + i}`);
    const four = (date: string, value = 80) => ['a', 'b', 'c', 'd'].map((who) => ({ who, date, value }));
    const now = { days: week(20), hasPlan: true, scores: [...four('2026-12-20', 90), ...four('2026-12-22', 90)] };
    const lone = { who: 'e', date: '2026-12-15', value: 10 };
    const before = { days: week(13), hasPlan: true, scores: [...four('2026-12-13'), lone] };
    // Last week's Tuesday was held back (one runner), so the comparison is Monday's, and says so.
    expect(F.accuracyBlock(now, before).value).toEqual({ pct: 90, through: '2026-12-22', change: F.some({ points: 10, through: '2026-12-21' }) });
    expect(F.accuracyBlock(now, { ...before, scores: [lone] }).value!.change).toEqual(F.none('too_few'));
    expect(F.accuracyBlock(now, { ...before, hasPlan: false, scores: [] }).value!.change).toEqual(F.none('no_plan'));
  });

  it('taking oneself out of a group of 4 leaves three people, not one', async () => {
    members(4);
    for (const a of A.slice(0, 4)) run(a, SUN);
    expect((await read()).accuracy.value).not.toBeNull();
    of(A[0]).default_hidden_fields = ['pace'];
    expect((await read()).accuracy).toEqual({ reason: 'too_few', value: null });
  });
});

describe('hidden pace', () => {
  it('a member hiding pace is out of accuracy and stays in the counts and km', async () => {
    members(6);
    run(A[5], SUN, { pace: 400 });
    for (const a of A.slice(0, 5)) run(a, SUN);
    expect((await read()).accuracy.value!.pct).toBeLessThan(100);
    of(A[5]).default_hidden_fields = ['pace'];
    const b = await read();
    expect(b.accuracy.value!.pct).toBe(100);
    expect(b.days[0].ran!.value).toEqual({ count: 6, of: 6 });
    expect(b.volume.value!.km).toBe(60);
    // Nothing says that somebody hides.
    expect(JSON.stringify(b)).not.toContain('hidden');
  });

  it('so is one run whose pace was hidden on the run', async () => {
    members(5);
    run(A[4], SUN, { pace: 400, hides: ['pace'] });
    for (const a of A.slice(0, 4)) run(a, SUN);
    expect((await read()).accuracy.value!.pct).toBe(100);
  });

  it('too few left because somebody hides reads too_few, never hidden', async () => {
    members(4);
    for (const a of A.slice(0, 4)) run(a, SUN);
    of(A[3]).default_hidden_fields = ['pace'];
    const b = await read();
    expect(b.accuracy).toEqual({ reason: 'too_few', value: null });
    expect(b.mine!.value!.pct).toBe(100);
  });

  it("the caller's own accuracy is absent as hidden", async () => {
    members(5);
    run(A[0], SUN);
    of(A[0]).default_hidden_fields = ['pace'];
    expect((await read()).mine).toEqual({ reason: 'hidden', value: null });
  });

  it('flags that cannot be read publish nothing made of the runs', async () => {
    members(5);
    for (const a of A.slice(0, 5)) run(a, SUN);
    delete (mem.tables as Record<string, unknown>).feed_items;
    const b = await read();
    for (const k of ['attendance', 'accuracy', 'trend', 'volume', 'histogram', 'mine'] as const) expect(b[k], k).toEqual({ reason: 'not_read', value: null });
    expect(b.days[0].ran).toEqual({ reason: 'not_read', value: null });
  });

  it('a run marked "only me" is in no pack number, and in the runner\'s own', async () => {
    members(5);
    run(A[0], SUN, { private: true });
    for (const a of A.slice(1, 5)) run(a, SUN);
    const b = await read();
    expect(b.days[0].ran!.value!.count).toBe(4);
    expect(b.volume.value!.runs).toBe(4);
    expect(b.mine!.value!.sessions).toBe(1);
  });
});

describe('who is counted', () => {
  it.each([
    ['removed', { status: 'removed' }], ['inactive', { status: 'inactive' }], ['paused', { availability: 'paused' }], ['waiting', { approved: false }],
    ['a youth', { is_youth: true }], ['a test account', { is_test_account: true }],
  ])('%s is not, for a member or staff', async (_what, over) => {
    members(4);
    mem.tables.athletes.push(athlete(A[4], over));
    run(A[4], SUN, { km: 30 });
    for (const a of A.slice(0, 4)) run(a, SUN);
    for (const c of [as(A[0]), as(COACH, true)]) {
      caller = c;
      const b = await read();
      expect(b.members).toBe(4);
      expect(b.days[0].ran!.value).toEqual({ count: 4, of: 4 });
      expect(b.volume.value!.km).toBe(40);
    }
  });

  it('they do not lift a pack over the minimum either', async () => {
    members(3);
    mem.tables.athletes.push(athlete(A[3], { is_youth: true }), athlete(A[4], { is_test_account: true }));
    for (const a of A.slice(0, 5)) run(a, SUN);
    caller = as(COACH, true);
    const b = await read();
    expect(b.members).toBe(3);
    expect(b.volume.reason).toBe('too_few');
  });

  it('a youth reads no pack; an adult finds no youth pack; staff read it', async () => {
    members(4);
    mem.tables.athletes.push(athlete(A[5], { is_youth: true }), ...A.slice(6, 10).map((id) => athlete(id, { is_youth: true, group_id: YOUTH_PACK })));
    caller = as(A[5]);
    expect((await call()).status).toBe(403);
    expect((await call(OTHER)).status).toBe(403);
    caller = as(A[6]);
    expect((await call(YOUTH_PACK)).status).toBe(403);
    caller = as(A[0]);
    expect((await call(YOUTH_PACK)).status).toBe(404);
    caller = as(COACH, true);
    expect((await read(YOUTH_PACK)).members).toBe(4);
  });

  it('the App Review account has its demo pack only, and nobody else finds that pack', async () => {
    members(4);
    mem.tables.athletes.push(...A.slice(6, 8).map((id) => athlete(id, { is_test_account: true, group_id: DEMO })));
    caller = as(A[6]);
    expect((await read(DEMO)).members).toBe(2);
    expect((await call(PACK)).status).toBe(404);
    caller = as(A[0]);
    expect((await call(DEMO)).status).toBe(404);
  });

  it('a youth list that cannot be read serves nothing', async () => {
    members(4);
    const from = mem.client.from;
    mem.client.from = (t: string) => {
      const q = from(t);
      const select = q.select.bind(q);
      q.select = (c: string) => (c === 'id, is_youth' ? { eq: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) } : select(c));
      return q;
    };
    expect((await call()).status).toBe(500);
  });
});

describe('the numbers', () => {
  it('the workout of each day, at the pack\'s own pace, and a one-day session over it', async () => {
    members(4);
    mem.tables.day_sessions.push({ session_date: TUE, title: 'מסלול', pack_paces: [215, 225, 235], published_at: '2026-12-20T00:00:00Z' });
    const b = await read();
    expect(b.days.map((d) => d.status)).toEqual(['past', 'past', 'today', 'future', 'future', 'future', 'future']);
    expect(b.days[0].workout).toEqual({ title: '10 ק״מ רצף', type: 'easy', optional: false, plannedKm: 10, paceSec: 283 });
    expect(b.days[1].workout).toBeNull();
    expect(b.days[2].workout).toMatchObject({ title: 'מסלול', paceSec: 215 });
    expect(b.days[3].ran).toBeNull();
    caller = as(STRANGER);
    expect((await read(OTHER)).days[0].workout!.paceSec).toBe(303);
  });

  it('attendance counts today, against the same hour last week', async () => {
    members(4);
    for (const a of A.slice(0, 4)) run(a, SUN);
    run(A[0], TUE);
    run(A[0], '2026-12-13'); run(A[1], '2026-12-13');
    run(A[0], '2026-12-15', { at: '19:00' });
    run(A[1], '2026-12-15', { at: '21:00' }); // after this hour
    run(A[2], '2026-12-17');                  // after this day
    const b = await read();
    expect(b.attendance.value).toEqual({ ran: 5, due: 8, pct: 63, change: { reason: null, value: { ran: 2, points: 25 } } });
  });

  it('a ride is no run; a session before joining is not owed; a draft is no plan', async () => {
    members(4);
    of(A[3]).created_at = `${MON}T08:00:00Z`;
    run(A[0], SUN, { type: 'cycling' });
    const b = await read();
    expect(b.days[0].ran!.value).toEqual({ count: 0, of: 3 });
    expect(b.attendance.value).toMatchObject({ ran: 0, due: 7 });
    mem.tables.weekly_plans.find((p) => p.week_start_date === SUN)!.status = 'draft';
    expect((await read()).planReason).toBe('no_plan');
  });

  it('one person, one vote: two sessions do not weigh double', () => {
    const scores = [{ who: 'a', date: '1', value: 100 }, { who: 'a', date: '1', value: 80 }, { who: 'b', date: '1', value: 50 }];
    expect(F.personMeans(scores, '1')).toEqual([90, 50]);
  });

  it('band edges', () => {
    const at = [59, 60, 69.6, 70, 79, 80, 90, 100];
    const b = F.histogramBlock({ days: ['1'], hasPlan: true, scores: at.map((value, i) => ({ who: String(i), date: '1', value })) });
    expect(b.value!.bands.map((x) => x.count)).toEqual([1, 1, 3, 1, 2]);
  });

  it('no plan: counts and km stay, the rest says so', async () => {
    members(4);
    mem.tables.weekly_plans.length = 0;
    for (const a of A.slice(0, 4)) run(a, SUN);
    const b = await read();
    expect(b.planReason).toBe('no_plan');
    expect(b.days.every((d) => d.workout === null)).toBe(true);
    expect(b.days[0].ran!.value!.count).toBe(4);
    expect(b.volume.value!.km).toBe(40);
    for (const k of ['attendance', 'accuracy', 'trend', 'histogram', 'mine'] as const) expect(b[k], k).toEqual({ reason: 'no_plan', value: null });
  });

  it('partial failure: no plans, or no scores, and the rest is still there', async () => {
    members(4);
    for (const a of A.slice(0, 4)) run(a, SUN);
    const laps = SCHEMA.athlete_activities;
    SCHEMA.athlete_activities = laps.filter((c) => c !== 'laps');
    const b = await read();
    SCHEMA.athlete_activities = laps;
    for (const k of ['accuracy', 'trend', 'histogram', 'mine'] as const) expect(b[k], k).toEqual({ reason: 'not_read', value: null });
    expect(b.attendance.reason).toBeNull();
    expect(b.volume.value!.km).toBe(40);
    delete (mem.tables as Record<string, unknown>).weekly_plans;
    const c = await read();
    expect(c.planReason).toBe('not_read');
    expect(c.attendance.reason).toBe('not_read');
    expect(c.volume.value!.km).toBe(40);
  });

  it('a finished week is read whole', async () => {
    members(4);
    for (const d of ['2026-12-13', '2026-12-15', '2026-12-17']) for (const a of A.slice(0, 4)) run(a, d);
    const b = await read(PACK, '?week=2026-12-16');
    expect(b.week).toBe('2026-12-13');
    expect(b.attendance.value).toMatchObject({ ran: 12, due: 12, pct: 100 });
    expect(b.accuracy.value!.through).toBe('2026-12-19');
  });
});

describe('cost', () => {
  const weeks = ['2026-11-15', '2026-11-22', '2026-11-29', '2026-12-06', '2026-12-13', SUN];
  const fill = (n: number) => { members(n); for (const a of A.slice(0, n)) for (const w of weeks) {
    // 5 km: short enough to be somebody's warm-up, so its neighbours are looked up. A match row with no lane yet is what the feed's own grading would write to.
    mem.tables.activity_plan_matches.push({ activity_id: run(a, w, { km: 5 }), workout_key: 'k', group_number: 1, ran_lane: null, resolved_lane: null, lane_source: null });
    run(a, w, { km: 2, at: '07:00' });
  } };

  it('a fixed number of queries: a pack of 12 costs what a pack of 4 does, and nothing is written', async () => {
    const cost = async (n: number) => { clearYouthCache(); fill(n); mem.log.length = 0; await read(); return mem.log.length; };
    const four = await cost(4);
    mem.tables.athletes.length = 0; mem.tables.athlete_activities.length = 0; mem.tables.feed_items.length = 0;
    const twelve = await cost(12);
    expect(twelve).toBe(four);
    expect(twelve).toBe(23);
    expect(mem.log.every((q) => q.op === 'select')).toBe(true);
  });
});

describe('the contract doc', () => {
  const examples = JSON.parse(readFileSync('docs/contracts/fixtures/feed-v5-pack.v1.examples.json', 'utf8')) as Record<string, Body>;
  it('every example fits the schema and is printed in the doc', () => {
    const doc = readFileSync('docs/contracts/feed-v5-pack.md', 'utf8');
    const printed = [...doc.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
    expect(Object.keys(examples)).toEqual(['normal', 'week', 'small', 'noPlan', 'hidden', 'partial']);
    expect(printed).toEqual(Object.values(examples));
    for (const [k, e] of Object.entries(examples)) expect(validate(IOS_CONTRACT.routes['packs.feed-summary'].response, e, IOS_CONTRACT.$defs), k).toEqual([]);
  });
});
