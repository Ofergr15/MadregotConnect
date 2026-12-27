import { describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { shiftDate } from '@/lib/academy/load';
import { athleteLoads, ensureActivityLoads, hasActivityLoadsTable, loadDailyRows, loadTestsFor, SCREEN_ROUNDS } from '@/lib/academy/load-server';
import { readCharacterization } from '@/lib/academy/characterization';
import { loadGoal } from '@/lib/academy/goal-server';

/**
 * R16: GET /api/academy/today was the longest launch chain (6 round trips cold). Three reads
 * moved earlier — the stored day rows beside the load pricing (load-server athleteLoads), the
 * characterization answers beside the goal row and read once (goal-server/me-reads), and the
 * trainee's own row beside the auth gate (the route). Each test here runs the OLD order, kept
 * verbatim below as the reference, and the new code on identical copies of the same rows, and
 * asks for the same answer, element for element and in order.
 */

const stream = vi.fn(() => { throw new Error('no Stream in tests'); });
vi.mock('@/lib/stream/server', () => ({ getStreamServerClient: () => stream() }));

// The route's gate, for the last block: who is asking is set per test.
let gate: { denied: Response | null; caller: Record<string, unknown> } = { denied: null, caller: {} };
vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: async () => gate }));
vi.mock('@/lib/academy/pairing-server', () => ({ mayCoach: async (c: { athleteId?: string }, who: string) => c.athleteId === who }));
let routeDb: ReturnType<typeof createMemoryDb> | null = null;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => routeDb!.client }));

const { loadGoalCharacterization } = await import('@/lib/academy/me-reads');
const { loadTraineeToday, readTraineeRow } = await import('@/lib/academy/today-server');

type Rows = Record<string, Array<Record<string, unknown>>>;
const TODAY = '2026-10-13';
const ME = '00000000-0000-4000-9000-000000000001';
const COACH = '00000000-0000-4000-9000-000000000002';
const GROUP = '00000000-0000-4000-9000-000000000003';
const id = (n: number) => `00000000-0000-4000-a000-${n.toString(16).padStart(12, '0')}`;

const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'coach_id', 'name', 'gender', 'group_id', 'is_academy', 'academy_coach_id', 'academy_band_id', 'avatar_url',
    'garmin_auth', 'strava_auth', 'garmin_last_sync_at', 'garmin_auth_failed_at', 'strava_last_sync_at', 'strava_auth_failed_at'],
  groups: ['id', 'name', 'coach_id', 'pace_profile'],
  weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at'],
  workout_deliveries: ['athlete_id', 'workout_date', 'status', 'plan_id', 'workout_key', 'workout_data'],
  athlete_wellness: ['athlete_id', 'date', 'sleep_seconds', 'resting_hr', 'fetched_at'],
  athlete_activities: ['id', 'athlete_id', 'start_time', 'activity_type', 'distance', 'duration', 'moving_duration', 'average_hr', 'max_hr', 'laps', 'splits', 'source'],
  academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
  academy_test_invitations: ['id', 'athlete_id', 'protocol', 'proposed_slots', 'confirmed_slot', 'status', 'created_at'],
  academy_candidates: ['id', 'athlete_id'],
  academy_characterizations: ['candidate_id', 'goal_type', 'target_race', 'target_race_date'],
  academy_goals: ['athlete_id', 'goal_type', 'target_race', 'target_race_date', 'goal_time_sec', 'event_id', 'distance_km', 'location', 'date_is_estimate', 'result_sec'],
  academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile'],
  activity_loads: ['activity_id', 'athlete_id', 'activity_date', 'load', 'source', 'threshold_sec', 'basis_test_date', 'formula_version', 'computed_at'],
};

/** Two databases holding the same rows (deep copies), one per side of the comparison. */
function twin(rows: Rows, schema: Record<string, string[]> = SCHEMA) {
  const make = () => {
    const db = createMemoryDb({ schema, unique: { activity_loads: [['activity_id']] } });
    for (const [t, list] of Object.entries(rows)) if (t in db.tables) db.tables[t].push(...structuredClone(list));
    return db;
  };
  return [make(), make()] as const;
}

const run = (n: number, date: string, km = 8, pace = 330) => ({
  id: id(n), athlete_id: ME, start_time: `${date}T07:00:00`, activity_type: 'running',
  distance: km * 1000, duration: km * pace, moving_duration: km * pace, average_hr: 148, max_hr: 175,
  laps: null, splits: Array.from({ length: km }, () => ({ distance: 1000, duration: pace, averageHR: 148 })),
});
const test30 = (n: number, date: string, distanceM: number) => ({
  id: id(n), athlete_id: ME, test_date: date, protocol: '30min', duration_sec: 1800, distance_m: distanceM, excluded_reason: null, status: 'approved',
});

// ── The old athleteLoads (before R16), verbatim but for the exports it calls ──
async function athleteLoadsBefore(supabase: any, athleteId: string, opts: { since: string; write: boolean; today: string }) {
  const today = opts.today;
  const tests = (await loadTestsFor(supabase, [athleteId]))[athleteId] || [];
  if (await hasActivityLoadsTable(supabase)) {
    const priced: any[] = [];
    let ensured = await ensureActivityLoads(supabase, athleteId, { write: opts.write, today, tests });
    priced.push(...ensured.rows);
    for (let round = 1; opts.write && ensured.pending > 0 && ensured.wrote > 0 && round < SCREEN_ROUNDS; round += 1) {
      ensured = await ensureActivityLoads(supabase, athleteId, { write: true, today, tests });
      priced.push(...ensured.rows);
    }
    const { rows, stored } = await loadDailyRows(supabase, [athleteId], opts.since, { today });
    if (stored) {
      const toDaily = (r: any) => ({ athleteId: r.athleteId, activityId: r.activityId, date: r.date, load: r.load, source: r.source });
      const fresh = new Map(priced.filter(r => r.date >= opts.since).map(r => [r.activityId, toDaily(r)]));
      const merged = rows.filter(r => !fresh.has(r.activityId)).concat([...fresh.values()]);
      merged.sort((a, b) => a.date.localeCompare(b.date));
      return { rows: merged, tests, stored: true, pending: ensured.pending };
    }
    return { rows, tests, stored: false, pending: 0 };
  }
  throw new Error('reference covers the stored path only');
}

// ── The old loadGoalCharacterization (before R16), verbatim ──
async function goalCharacterizationBefore(supabase: any, athleteId: string) {
  try {
    const read = await loadGoal(supabase, athleteId);
    if (read.source === 'goals') {
      const g = read.goal;
      return {
        ...readCharacterization({ candidate_id: '' }),
        goalType: g.goalType, targetRace: g.targetRace, targetRaceDate: g.targetRaceDate,
        goalTimeSec: g.goalTimeSec, distanceKm: g.distanceKm ?? null, dateIsEstimate: !!g.dateIsEstimate, resultSec: g.resultSec ?? null,
      };
    }
  } catch { /* the characterization below */ }
  const { data: cands, error } = await supabase.from('academy_candidates').select('id').eq('athlete_id', athleteId);
  if (error || !cands?.length) return null;
  const { data: rows, error: cErr } = await supabase
    .from('academy_characterizations')
    .select('candidate_id, goal_type, target_race, target_race_date')
    .in('candidate_id', cands.map((c: { id: string }) => c.id));
  if (cErr || !rows?.length) return null;
  const read = rows.map((r: Record<string, unknown>) => readCharacterization(r));
  return read.find((c: any) => c.targetRace) ?? read.find((c: any) => c.goalType) ?? null;
}

/** The client with every activity_loads upsert failing — the "write did not land" path. */
function failingUpserts(client: any) {
  return new Proxy(client, {
    get(target, prop) {
      if (prop !== 'from') return Reflect.get(target, prop);
      return (table: string) => {
        const q = target.from(table);
        if (table !== 'activity_loads') return q;
        return new Proxy(q, { get: (o, p) => (p === 'upsert' ? async () => ({ data: null, error: { message: 'boom' } }) : Reflect.get(o, p)) });
      };
    },
  });
}

describe('athleteLoads: the stored day rows read beside the pricing = read after it', () => {
  const since = shiftDate(TODAY, -400);
  // A screen window shorter than the pricing window, so a run can be priced yet fall outside it.
  const short = shiftDate(TODAY, -60);
  const cases: Array<[string, () => Rows, { write: boolean; failUpserts?: boolean; since?: string }]> = [
    ['a first open: nothing stored, everything priced and written', () => ({
      academy_tests: [test30(1, '2026-09-01', 7143)],
      athlete_activities: [run(10, '2026-10-01'), run(11, '2026-10-05'), run(12, '2026-10-05', 5, 300), run(13, '2026-10-12', 12, 345)],
    }), { write: true }],
    ['some stored, some missing, some stale after a new test', () => ({
      academy_tests: [test30(1, '2026-07-01', 6897), test30(2, '2026-09-16', 7143)],
      athlete_activities: [run(10, '2026-09-10'), run(11, '2026-10-01'), run(12, '2026-10-02')],
      activity_loads: [
        { activity_id: id(10), athlete_id: ME, activity_date: '2026-09-10', load: 50, source: 'pace', threshold_sec: 261, basis_test_date: '2026-07-01', formula_version: 1, computed_at: '2026-09-11T00:00:00Z' },
        { activity_id: id(11), athlete_id: ME, activity_date: '2026-10-01', load: 60, source: 'pace', threshold_sec: 261, basis_test_date: '2026-07-01', formula_version: 1, computed_at: '2026-10-02T00:00:00Z' },
      ],
    }), { write: true }],
    ['view-as: priced, nothing written', () => ({
      academy_tests: [test30(1, '2026-09-01', 7143)],
      athlete_activities: [run(10, '2026-10-01'), run(11, '2026-10-05')],
      activity_loads: [{ activity_id: id(10), athlete_id: ME, activity_date: '2026-10-01', load: 1, source: 'pace', threshold_sec: 1, basis_test_date: null, formula_version: 0, computed_at: null }],
    }), { write: false }],
    ['a long history priced over several rounds', () => ({
      academy_tests: [test30(1, '2025-01-01', 7143)],
      athlete_activities: Array.from({ length: 380 }, (_, i) => run(100 + i, shiftDate(TODAY, -(i + 1)))),
    }), { write: true }],
    ['a stored row whose run moved before the window: written over, so gone', () => ({
      academy_tests: [test30(1, '2026-09-01', 7143)],
      athlete_activities: [run(10, shiftDate(TODAY, -70)), run(11, '2026-10-05')],
      activity_loads: [{ activity_id: id(10), athlete_id: ME, activity_date: shiftDate(TODAY, -50), load: 70, source: 'pace', threshold_sec: 1, basis_test_date: null, formula_version: 0, computed_at: null }],
    }), { write: true, since: short }],
    ['the same under view-as: nothing written, so the stored row stays', () => ({
      academy_tests: [test30(1, '2026-09-01', 7143)],
      athlete_activities: [run(10, shiftDate(TODAY, -70)), run(11, '2026-10-05')],
      activity_loads: [{ activity_id: id(10), athlete_id: ME, activity_date: shiftDate(TODAY, -50), load: 70, source: 'pace', threshold_sec: 1, basis_test_date: null, formula_version: 0, computed_at: null }],
    }), { write: false, since: short }],
    ['every upsert fails: the stored rows stay as they were', () => ({
      academy_tests: [test30(1, '2026-09-01', 7143)],
      athlete_activities: [run(10, shiftDate(TODAY, -70)), run(11, '2026-10-05'), run(12, '2026-10-06')],
      activity_loads: [{ activity_id: id(10), athlete_id: ME, activity_date: shiftDate(TODAY, -50), load: 70, source: 'pace', threshold_sec: 1, basis_test_date: null, formula_version: 0, computed_at: null }],
    }), { write: true, failUpserts: true, since: short }],
  ];
  for (const [name, rows, o] of cases) {
    it(name, async () => {
      const [a, b] = twin(rows());
      const ca = o.failUpserts ? failingUpserts(a.client) : a.client;
      const cb = o.failUpserts ? failingUpserts(b.client) : b.client;
      const before = await athleteLoadsBefore(ca, ME, { since: o.since ?? since, write: o.write, today: TODAY });
      const after = await athleteLoads(cb, ME, { since: o.since ?? since, write: o.write, today: TODAY });
      expect(after).toEqual(before);
      expect(after.rows.length).toBeGreaterThan(0);
      const strip = (t: Array<Record<string, unknown>>) => t.map(({ computed_at: _c, id: _i, created_at: _t, ...r }) => r);
      expect(strip(b.tables.activity_loads)).toEqual(strip(a.tables.activity_loads));
    });
  }
});

describe('loadGoalCharacterization: one characterization read beside the goal = the old two after it', () => {
  const cand = (n: number) => ({ id: id(n), athlete_id: ME });
  const char = (n: number, goal: string | null, race: string | null, date: string | null) => ({ candidate_id: id(n), goal_type: goal, target_race: race, target_race_date: date });
  const goalRow = { athlete_id: ME, goal_type: 'race', target_race: 'Tel Aviv Marathon', target_race_date: '2027-02-26', goal_time_sec: 12600, event_id: null, distance_km: 42.2, location: null, date_is_estimate: false, result_sec: null };
  const cases: Array<[string, Rows, Record<string, string[]>?]> = [
    ['a goal row (144) answers; the call is not used', { academy_goals: [goalRow], academy_candidates: [cand(1)], academy_characterizations: [char(1, 'improve', 'Jerusalem', '2027-03-20')] }],
    ['no goal row: the call\'s answers', { academy_candidates: [cand(1)], academy_characterizations: [char(1, 'race', 'Jerusalem', '2027-03-20')] }],
    ['a re-application: the candidate that names a race', { academy_candidates: [cand(1), cand(2)], academy_characterizations: [char(1, 'improve', null, null), char(2, 'race', 'Eilat', '2027-01-10')] }],
    ['a call with a goal type only', { academy_candidates: [cand(1)], academy_characterizations: [char(1, 'improve', null, null)] }],
    ['a candidate with no call', { academy_candidates: [cand(1)] }],
    ['nothing at all', {}],
    ['an empty goal row falls through to the call', { academy_goals: [{ ...goalRow, goal_type: null, target_race: null, target_race_date: null, goal_time_sec: null, distance_km: null }], academy_candidates: [cand(1)], academy_characterizations: [char(1, 'race', 'Haifa', '2027-04-01')] }],
    ['before migration 144 (no goals table)', { academy_candidates: [cand(1)], academy_characterizations: [char(1, 'race', 'Haifa', '2027-04-01')] },
      Object.fromEntries(Object.entries(SCHEMA).filter(([t]) => t !== 'academy_goals'))],
    ['before the characterization table', { academy_candidates: [cand(1)] },
      Object.fromEntries(Object.entries(SCHEMA).filter(([t]) => t !== 'academy_characterizations'))],
  ];
  for (const [name, rows, schema] of cases) {
    it(name, async () => {
      const [a, b] = twin(rows, schema);
      const before = await goalCharacterizationBefore(a.client, ME);
      const after = await loadGoalCharacterization(b.client as never, ME);
      expect(after).toEqual(before);
      // ...and with no more reads than before: the candidate/characterization pair once, at most.
      expect(b.log.filter(l => l.table === 'academy_candidates').length).toBeLessThanOrEqual(1);
    });
  }
});

describe('loadTraineeToday: the trainee row started by the caller = read inside', () => {
  const WEEK = '2026-10-11';
  const rows = (): Rows => ({
    groups: ['2:30', '2:35', '2:45'].map((g, i) => ({ id: i === 1 ? GROUP : id(800 + i), name: g, coach_id: COACH_ID, pace_profile: { marathonGoal: g } })),
    athletes: [
      { id: ME, coach_id: COACH_ID, name: 'Shahar', gender: 'male', group_id: GROUP, is_academy: true, academy_coach_id: COACH, academy_band_id: null, avatar_url: null },
      { id: COACH, coach_id: COACH_ID, name: 'Sahar', gender: 'male', group_id: null, is_academy: false, academy_coach_id: null, academy_band_id: null, avatar_url: 'https://x/a.png' },
    ],
    weekly_plans: [{ id: id(900), coach_id: COACH_ID, athlete_id: null, week_start_date: WEEK, status: 'pushed', created_at: '2026-10-10T10:00:00Z',
      parsed_workouts: { workouts: [{ dayOfWeek: 2, name: 'easy', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 8000, targetType: 'pace', targetPaceMinPerKm: 360, targetPaceMaxPerKm: 360 }] }] } }],
    academy_tests: [test30(1, '2026-09-01', 7143)],
    athlete_activities: [run(10, '2026-10-01'), run(11, '2026-10-12'), run(12, TODAY)],
    athlete_wellness: [{ athlete_id: ME, date: '2026-10-12', sleep_seconds: 25000, resting_hr: 50, fetched_at: '2026-10-12T05:00:00Z' }],
    academy_candidates: [{ id: id(1), athlete_id: ME }],
    academy_characterizations: [{ candidate_id: id(1), goal_type: 'race', target_race: 'Jerusalem', target_race_date: '2027-03-20' }],
  });
  for (const write of [true, false]) {
    it(`same payload and parts, write=${write}`, async () => {
      const now = new Date('2026-10-13T06:42:00+03:00');
      const [a, b] = twin(rows());
      const inside = await loadTraineeToday(a.client as never, ME, { write, unread: false, now });
      const started = await loadTraineeToday(b.client as never, ME, { write, unread: false, now, me: readTraineeRow(b.client as never, ME) });
      expect('dayState' in inside.payload).toBe(true);
      expect(started).toEqual(inside);
    });
  }
  it('a non-member started early is still "not a member"', async () => {
    const [a] = twin({ athletes: [{ id: ME, name: 'x', is_academy: false }] });
    expect(await loadTraineeToday(a.client as never, ME, { write: true, unread: false, me: readTraineeRow(a.client as never, ME) }))
      .toEqual({ payload: { isMember: false }, parts: null });
  });
});

describe('GET /api/academy/today: the row asked beside the gate', () => {
  const seed = () => {
    const [db] = twin({ athletes: [{ id: ME, coach_id: COACH_ID, name: 'Shahar', gender: 'male', group_id: null, is_academy: true, academy_coach_id: null, academy_band_id: null, avatar_url: null }] });
    routeDb = db;
    return db;
  };
  const GET = async (headers: Record<string, string>) =>
    (await import('@/app/api/academy/today/route')).GET(new Request(`http://x/api/academy/today?athleteId=${ME}`, { headers }));

  it('the same body with a credential (row asked early) as without (row asked after the gate)', async () => {
    const now = new Date('2026-10-13T06:42:00+03:00');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    try {
      gate = { denied: null, caller: { athleteId: ME, isStaff: false } };
      seed();
      const early = await (await GET({ authorization: 'Bearer t' })).json();
      seed();
      const late = await (await GET({})).json();
      expect(early.isMember).toBe(true);
      expect(early).toEqual(late);
    } finally { vi.useRealTimers(); }
  });

  it('a denied caller gets the denial and nothing of the row', async () => {
    gate = { denied: new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }), caller: {} };
    seed();
    const r = await GET({ authorization: 'Bearer t' });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'forbidden' });
  });

  it('a caller who may not coach this trainee gets 403 and nothing of the row', async () => {
    gate = { denied: null, caller: { athleteId: 'someone-else', isStaff: true } };
    seed();
    const r = await GET({ authorization: 'Bearer t' });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'forbidden' });
  });

  it('an anonymous request costs no query', async () => {
    gate = { denied: new Response('{}', { status: 401 }), caller: {} };
    const db = seed();
    expect((await GET({})).status).toBe(401);
    expect(db.log).toEqual([]);
  });
});
