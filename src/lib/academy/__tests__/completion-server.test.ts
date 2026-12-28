import { describe, it, expect, vi } from 'vitest';

const coachMap = vi.hoisted(() => ({ value: new Map<string, string[]>() }));
const goalState = vi.hoisted(() => ({ source: new Map<string, string>(), stored: true }));

vi.mock('../trainee-coaches', () => ({ coachIdsByTrainee: vi.fn(async () => coachMap.value) }));
vi.mock('../goal-server', () => ({
  loadGoals: vi.fn(async (_db: unknown, ids: string[]) => ({
    goals: new Map(ids.map((id) => [id, { source: goalState.source.get(id) ?? 'none', goal: { goalType: null, targetRace: null, targetRaceDate: null, goalTimeSec: null } }])),
    stored: goalState.stored,
  })),
}));

import { loadCompletion } from '../completion-server';

const TODAY = '2026-12-17';
const A = 'a1', B = 'b2', COACH = 'c9';

type Res = { data: unknown; error: unknown };

/** athletes (roster, then coach names) and academy_tests, each a fixed answer. */
function fakeDb(o: { roster: Res; tests?: Res[]; coaches?: Res }) {
  const testSelects: string[] = [];
  let athletesCall = 0, testsCall = 0;
  const chain = (res: () => Res) => {
    const c: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'order', 'range']) c[m] = () => c;
    c.then = (r: (v: unknown) => unknown) => Promise.resolve(res()).then(r);
    return c;
  };
  const db = {
    from: (table: string) => {
      if (table === 'athletes') return chain(() => (athletesCall++ === 0 ? o.roster : o.coaches ?? { data: [], error: null }));
      if (table === 'academy_tests') {
        const c = chain(() => (o.tests ?? [])[testsCall++] ?? { data: [], error: null });
        const sel = c.select as () => unknown;
        c.select = (cols: string) => { testSelects.push(cols); return sel(); };
        return c;
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
  return { db: db as never, testSelects };
}

const person = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: `Trainee ${id}`, gender: 'f', is_academy: true, approved: true, status: 'active',
  academy_coach_id: null, academy_band_id: `band-${id}`, academy_bands: { band_number: 2 }, ...over,
});
const test30 = (athlete: string, over: Record<string, unknown> = {}) => ({
  id: `t-${athlete}`, athlete_id: athlete, test_date: '2026-12-01', protocol: '30min',
  duration_sec: 1800, distance_m: 7500, avg_hr: 170, activity_id: null, excluded_reason: null, status: 'approved', ...over,
});

describe('loadCompletion', () => {
  it('answers an empty roster without reading tests', async () => {
    const { db, testSelects } = fakeDb({ roster: { data: [], error: null } });
    const r = await loadCompletion(db, null, TODAY);
    expect(r).toEqual({ rows: [], summary: { total: 0, ready: 0, missing: 0, needTest: 0, pending: 0 }, goalsStored: true });
    expect(testSelects).toEqual([]);
  });

  it('returns the roster error as is', async () => {
    const error = { code: 'XX000', message: 'boom' };
    const { db } = fakeDb({ roster: { data: null, error } });
    expect(await loadCompletion(db, null, TODAY)).toEqual({ error });
  });

  it('keeps only approved, not-removed academy members', async () => {
    const { db } = fakeDb({
      roster: { data: [person(A), person('x', { is_academy: false }), person('y', { approved: false }), person('z', { status: 'removed' })], error: null },
    });
    const r = await loadCompletion(db, null, TODAY);
    expect('rows' in r && r.rows.map((p) => p.athleteId)).toEqual([A]);
  });

  it('narrows to the visible set (a coach sees only their own trainees)', async () => {
    const { db } = fakeDb({ roster: { data: [person(A), person(B)], error: null } });
    const r = await loadCompletion(db, new Set([B]), TODAY);
    expect('rows' in r && r.rows.map((p) => p.athleteId)).toEqual([B]);
  });

  it('shows an approved 30-minute test as the last test, typed vs from the watch', async () => {
    coachMap.value = new Map([[A, [COACH]]]);
    goalState.source = new Map([[A, 'own']]);
    const { db } = fakeDb({
      roster: { data: [person(A)], error: null },
      tests: [{ data: [test30(A, { activity_id: 'act-1' })], error: null }],
      coaches: { data: [{ id: COACH, name: 'Coach Name' }], error: null },
    });
    const r = await loadCompletion(db, null, TODAY);
    if (!('rows' in r)) throw new Error('expected rows');
    const row = r.rows[0];
    expect(row.lastTest).toMatchObject({ testId: `t-${A}`, date: '2026-12-01', protocol: '30min', status: 'approved', source: 'watch', avgHr: 170 });
    expect(row.lastTest!.paceSec).toBe(Math.round(1800 / 7.5));
    expect(row.pendingTest).toBeNull();
    expect(row.coachIds).toEqual([COACH]);
    expect(row.coachNames).toEqual(['Coach Name']);
    expect(row.bandId).toBe(`band-${A}`);
    expect(row.gender).toBe('f');
    expect(row.ready).toBe(true);
    expect(r.summary).toMatchObject({ total: 1, ready: 1, missing: 0 });
  });

  it('puts a waiting test in pendingTest, not lastTest, and counts it as pending', async () => {
    // Only the test is missing (band and coach present), so the next step is the approval.
    coachMap.value = new Map([[A, [COACH]]]);
    goalState.source = new Map([[A, 'own']]);
    const { db } = fakeDb({
      roster: { data: [person(A)], error: null },
      tests: [{ data: [test30(A, { status: 'pending', activity_id: null })], error: null }],
    });
    const r = await loadCompletion(db, null, TODAY);
    if (!('rows' in r)) throw new Error('expected rows');
    expect(r.rows[0].lastTest).toBeNull();
    expect(r.rows[0].pendingTest).toMatchObject({ status: 'pending', source: 'typed' });
    expect(r.rows[0].action).toBe('approve');
    expect(r.summary.pending).toBe(1);
  });

  it('never offers an excluded test as the last test', async () => {
    const { db } = fakeDb({
      roster: { data: [person(A)], error: null },
      tests: [{ data: [test30(A, { excluded_reason: 'not a max effort' })], error: null }],
    });
    const r = await loadCompletion(db, null, TODAY);
    if (!('rows' in r)) throw new Error('expected rows');
    expect(r.rows[0].lastTest).toBeNull();
  });

  it('retries the tests read without `status` before migration 108', async () => {
    const legacy = test30(A);
    delete (legacy as Record<string, unknown>).status;
    const { db, testSelects } = fakeDb({
      roster: { data: [person(A)], error: null },
      tests: [
        { data: null, error: { code: '42703', message: 'column academy_tests.status does not exist' } },
        { data: [legacy], error: null },
      ],
    });
    const r = await loadCompletion(db, null, TODAY);
    if (!('rows' in r)) throw new Error('expected rows');
    expect(testSelects).toHaveLength(2);
    expect(testSelects[0]).toContain('status');
    expect(testSelects[1]).not.toContain('status');
    // No status column: every row is the club's own, approved.
    expect(r.rows[0].lastTest?.status).toBe('approved');
  });

  it('reads a missing tests table as nobody tested', async () => {
    const { db } = fakeDb({
      roster: { data: [person(A)], error: null },
      tests: [{ data: null, error: { code: '42P01', message: 'relation does not exist' } }],
    });
    const r = await loadCompletion(db, null, TODAY);
    if (!('rows' in r)) throw new Error('expected rows');
    expect(r.rows[0].test).toBe('none');
    expect(r.rows[0].lastTest).toBeNull();
    expect(r.summary.needTest).toBe(1);
  });

  it('passes goalsStored through (false before migration 144)', async () => {
    goalState.stored = false;
    const { db } = fakeDb({ roster: { data: [person(A)], error: null } });
    const r = await loadCompletion(db, null, TODAY);
    goalState.stored = true;
    expect('goalsStored' in r && r.goalsStored).toBe(false);
  });
});
