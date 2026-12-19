import { beforeEach, describe, expect, it } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { loadCompletion, type CompletionPayload } from '@/lib/academy/completion-server';

/**
 * lib/academy/completion-server — the reads behind "השלמת פרטים", called directly (the
 * routes' scope gates are tested in academyCompletionRoutes). What only these reads can get
 * wrong: who is on the roster, which test row becomes `lastTest` / `pendingTest` and how it
 * is shown, and the pre-migration fallbacks (no status column, no tests table, no goals).
 */

const TODAY = '2026-10-11';
const COACH = uid();
const BAND4 = uid();

const SCHEMA: Record<string, string[]> = {
  athletes: ['id', 'coach_id', 'name', 'gender', 'is_academy', 'approved', 'status', 'academy_coach_id', 'academy_band_id'],
  academy_bands: ['id', 'band_number', 'name', 'goal', 'pace_profile'],
  academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'avg_hr', 'activity_id', 'excluded_reason', 'status'],
  academy_candidates: ['id', 'athlete_id'],
  academy_characterizations: ['candidate_id', 'goal_type', 'target_race', 'target_race_date'],
  academy_goals: ['athlete_id', 'goal_type', 'target_race', 'target_race_date', 'goal_time_sec'],
};

let db: ReturnType<typeof createMemoryDb>;

function seed(schema: Record<string, string[]> = SCHEMA) {
  db = createMemoryDb({ schema });
  if (db.tables.academy_bands) db.tables.academy_bands.push({ id: BAND4, band_number: 4, name: 'דבוקה 4', goal: null, pace_profile: {} });
  db.tables.athletes.push({ id: COACH, coach_id: COACH_ID, name: 'Sahar Azar', gender: 'male', is_academy: false, approved: true, status: 'active', academy_coach_id: null, academy_band_id: null });
}

function person(name: string, over: Record<string, unknown> = {}): string {
  const id = uid();
  db.tables.athletes.push({
    id, coach_id: COACH_ID, name, gender: 'female', is_academy: true, approved: true, status: 'active',
    academy_coach_id: COACH, academy_band_id: BAND4, ...over,
  });
  return id;
}

function test(athleteId: string, over: Record<string, unknown> = {}): string {
  const id = uid();
  db.tables.academy_tests.push({
    id, athlete_id: athleteId, test_date: '2026-10-01', protocol: '30min', duration_sec: 1800, distance_m: 7000,
    avg_hr: null, activity_id: null, excluded_reason: null, status: 'approved', ...over,
  });
  return id;
}

async function load(visible: Set<string> | null = null): Promise<CompletionPayload> {
  const out = await loadCompletion(db.client, visible, TODAY);
  if ('error' in out) throw new Error('unexpected error');
  return out;
}
const rowOf = (p: CompletionPayload, id: string) => p.rows.find(r => r.athleteId === id)!;

beforeEach(() => seed());

describe('the roster', () => {
  it('nobody on it: an empty, all-zero list that reads no tests', async () => {
    const out = await load();
    expect(out).toEqual({ rows: [], summary: { total: 0, ready: 0, missing: 0, needTest: 0, pending: 0 }, goalsStored: true });
    expect(db.log.some(l => l.table === 'academy_tests')).toBe(false);
  });

  it('approved academy members only: no club runner, no refused, no removed', async () => {
    const shahar = person('Shahar');
    person('Club Runner', { is_academy: false });
    person('Refused', { approved: false });
    person('Removed', { status: 'removed' });
    const unset = person('Approval unset', { approved: null });
    const out = await load();
    expect(out.rows.map(r => r.athleteId).sort()).toEqual([shahar, unset].sort());
  });

  it('another club\'s athletes are never read in', async () => {
    person('Mine');
    db.tables.athletes.push({ id: uid(), coach_id: uid(), name: 'Elsewhere', gender: null, is_academy: true, approved: true, status: 'active', academy_coach_id: null, academy_band_id: null });
    expect((await load()).rows.map(r => r.name)).toEqual(['Mine']);
  });

  it('`visible` narrows the roster; an empty set shows nobody', async () => {
    const a = person('A');
    person('B');
    expect((await load(new Set([a]))).rows.map(r => r.athleteId)).toEqual([a]);
    expect((await load(new Set())).rows).toEqual([]);
  });

  it('a roster read error is returned, not thrown', async () => {
    seed({ ...SCHEMA, athletes: ['id', 'coach_id', 'name'] });
    const out = await loadCompletion(db.client, null, TODAY);
    expect(out).toHaveProperty('error');
    expect((out as { error: { code: string } }).error.code).toBe('42703');
  });

  it('band, gender and coach come from the roster and the pairing', async () => {
    const id = person('Noa', { gender: 'female' });
    const noBand = person('Yoav', { gender: 'male', academy_band_id: null });
    const out = await load();
    expect(rowOf(out, id)).toMatchObject({ bandId: BAND4, bandNumber: 4, gender: 'female', coachIds: [COACH], coachNames: ['Sahar Azar'] });
    expect(rowOf(out, noBand)).toMatchObject({ bandId: null, bandNumber: null, gender: 'male' });
  });
});

describe('the tests', () => {
  it('lastTest is the newest approved, not-excluded test, shown as the form needs it', async () => {
    const id = person('Shahar');
    test(id, { test_date: '2026-09-01', distance_m: 6000 });
    test(id, { test_date: '2026-10-05T07:00:00Z', distance_m: 9000, excluded_reason: 'watch glitch' });
    const newest = test(id, { test_date: '2026-10-01T06:30:00Z', distance_m: 7000, avg_hr: '172', activity_id: 'act-1' });
    const row = rowOf(await load(), id);
    expect(row.lastTest).toEqual({
      testId: newest, date: '2026-10-01', protocol: '30min', durationSec: 1800, distanceM: 7000,
      avgHr: 172, paceSec: 257, status: 'approved', source: 'watch',
    });
    expect(row.pendingTest).toBeNull();
  });

  it('a typed test with no protocol reads as 30min; a pending one is pendingTest, never lastTest', async () => {
    const id = person('Noa');
    const pending = test(id, { test_date: '2026-10-09', status: 'pending', protocol: null });
    const out = await load();
    const row = rowOf(out, id);
    expect(row.lastTest).toBeNull();
    expect(row.pendingTest).toMatchObject({ testId: pending, protocol: '30min', status: 'pending', source: 'typed', avgHr: null });
    expect(row.action).toBe('approve');
    expect(out.summary.pending).toBe(1);
  });

  it('a test with no distance has no pace', async () => {
    const id = person('Zero');
    test(id, { distance_m: 0 });
    expect(rowOf(await load(), id).lastTest).toMatchObject({ distanceM: 0, paceSec: null });
  });

  it('one person\'s tests never land on another', async () => {
    const a = person('A');
    const b = person('B');
    test(a);
    const out = await load();
    expect(rowOf(out, a).lastTest).not.toBeNull();
    expect(rowOf(out, b).lastTest).toBeNull();
    expect(rowOf(out, b).test).toBe('none');
  });

  it('before migration 108 (no status): every row is approved', async () => {
    seed({ ...SCHEMA, academy_tests: SCHEMA.academy_tests.filter(c => c !== 'status') });
    const id = person('Old');
    const t = test(id);
    delete db.tables.academy_tests[0].status;
    const row = rowOf(await load(), id);
    expect(row.lastTest).toMatchObject({ testId: t, status: 'approved' });
  });

  it('before migration 105 (no tests table): everybody needs a test, and nothing fails', async () => {
    const schema = { ...SCHEMA };
    delete schema.academy_tests;
    seed(schema);
    const id = person('New');
    const out = await load();
    expect(rowOf(out, id)).toMatchObject({ test: 'none', lastTest: null, pendingTest: null });
    expect(out.summary).toMatchObject({ total: 1, needTest: 1 });
  });
});

describe('the goal', () => {
  it('goalsStored is false before migration 144, and the row still has a goal object', async () => {
    const schema = { ...SCHEMA };
    delete schema.academy_goals;
    seed(schema);
    const id = person('Shahar');
    const out = await load();
    expect(out.goalsStored).toBe(false);
    expect(rowOf(out, id).goal).toBeTruthy();
    expect(rowOf(out, id).hasGoal).toBe(false);
  });

  it('a stored goal counts as having one', async () => {
    const id = person('Runner');
    db.tables.academy_goals.push({ athlete_id: id, goal_type: 'marathon', target_race: 'Tel Aviv', target_race_date: '2027-02-26', goal_time_sec: 12600 });
    const out = await load();
    expect(out.goalsStored).toBe(true);
    expect(rowOf(out, id).hasGoal).toBe(true);
  });
});
