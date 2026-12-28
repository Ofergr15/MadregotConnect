import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { academyBulkDb, bulkManager } from './helpers/academy-bulk-db';
import { israelToday } from '@/lib/utils';

/**
 * The undo of a move-in: every write after "they are out" is checked, a failure is said, and a second press
 * finishes the rest. Somebody who is out already is not answered as if they were still in.
 */

let broken: string | null = null;
/** Somebody else's write, at the moment the broken one fails. */
let meanwhile: (() => void) | null = null;
let db = academyBulkDb(() => null);
const fresh = () => academyBulkDb((q) => {
  if (`${q.table}.${q.op}` !== broken) return null;
  meanwhile?.();
  return { message: 'timeout' };
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const leftThread = vi.fn(async (..._a: unknown[]) => {});
vi.mock('@/lib/academy/thread-server', async (orig) => ({ ...(await orig<object>()), syncAcademyThreadCoaches: async () => ({ members: [], removed: [] }), leaveAcademyThread: (...a: unknown[]) => leftThread(...a) }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async () => {}) }));

const { runBulk } = await import('@/lib/academy/manage-server');
const { parseBulk } = await import('@/lib/academy/manage');
const post = async (body: Record<string, unknown>) => {
  const req = parseBulk({ athleteIds: ['plain'], ...body });
  if (typeof req === 'string') throw new Error(req);
  return (await (await runBulk(req, bulkManager as never)).json()).results[0];
};
const undo = () => post({ action: 'undoMove' });
const row = () => db.tables.athletes.find((a) => a.id === 'plain')!;
const of = (table: string) => db.tables[table].filter((r) => r.athlete_id === 'plain');
const left = () => ['academy_trainee_coaches', 'academy_coach_history', 'academy_candidates'].map((t) => of(t).length);
const all = () => JSON.stringify(db.tables);
const fromForm = () => db.tables.academy_candidates.push({
  id: 'c1', name: 'Plain', source: 'instagram', athlete_id: 'plain', accepted_at: null, archived_at: null, created_at: '2026-04-20T08:00:00Z',
});

beforeEach(() => {
  broken = null;
  meanwhile = null;
  leftThread.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = fresh();
});

// The move writes nothing into anybody's week, and neither does the undo: whose week they read follows `is_academy` alone.
it('the week after an undo is the club\'s again, also when their coach already sent them one', async () => {
  const { ownPlanRowsCount, withoutOwnRows } = await import('@/lib/plans/scope-server');
  const rows = [{ id: 'club', athlete_id: null }, { id: 'coach', athlete_id: 'plain' }, { id: 'race', athlete_id: 'plain', parsed_workouts: { manual: true } }];
  const theirs = async () => withoutOwnRows(rows, await ownPlanRowsCount('plain')).map((r) => r.id);
  expect(await theirs()).toEqual(['club', 'race']);
  await post({ action: 'add', existing: true, coachIds: ['dana'] });
  expect(await theirs()).toEqual(['club', 'coach', 'race']);
  expect(await undo()).toMatchObject({ ok: true });
  expect(await theirs()).toEqual(['club', 'race']);
});

describe('a move with a coach: the undo stops halfway', () => {
  it.each([
    ['academy_trainee_coaches.delete', [1, 1, 1]],
    ['academy_candidates.delete', [0, 1, 1]],
    ['academy_coach_history.delete', [0, 1, 0]],
  ])('%s fails: said, and the second press finishes', async (what, still) => {
    expect(await post({ action: 'add', existing: true, coachIds: ['dana'] })).toMatchObject({ ok: true });
    expect(left()).toEqual([1, 1, 1]);
    broken = what;
    expect(await undo()).toMatchObject({ ok: false, error: 'undo_partial' });
    expect(row()).toMatchObject({ is_academy: false, academy_coach_id: null, academy_joined_on: null });
    expect(left()).toEqual(still);
    expect(await undo()).toMatchObject({ ok: false, error: 'undo_partial' });
    broken = null;
    expect(await undo()).toEqual({ athleteId: 'plain', ok: true });
    expect(left()).toEqual([0, 0, 0]);
    expect(await undo()).toMatchObject({ ok: false, error: 'already_out' });
  });

  it('the card they had from the form goes back into the funnel on the second press', async () => {
    fromForm();
    await post({ action: 'add', existing: true, coachIds: ['dana'] });
    broken = 'academy_candidates.update';
    expect(await undo()).toMatchObject({ error: 'undo_partial' });
    broken = null;
    expect(await undo()).toMatchObject({ ok: true });
    expect(of('academy_candidates')).toEqual([expect.objectContaining({ id: 'c1', source: 'instagram', accepted_at: null })]);
  });

  it('what was left could not be read: not called finished', async () => {
    await post({ action: 'add', existing: true, coachIds: ['dana'] });
    broken = 'academy_coach_history.delete';
    await undo();
    broken = 'academy_coach_history.select';
    expect(await undo()).toMatchObject({ ok: false, error: 'undo_partial' });
  });

  it('a second press takes nothing of an earlier time here', async () => {
    Object.assign(row(), { academy_joined_on: '2026-05-01' });
    const old = { id: 'h2', athlete_id: 'plain', coach_id: 'guy', started_on: '2026-05-01', ended_on: '2026-09-09' };
    db.tables.academy_coach_history.push(old);
    await post({ action: 'add', existing: true, coachIds: ['dana'] });
    broken = 'academy_coach_history.delete';
    expect(await undo()).toMatchObject({ error: 'undo_partial' });
    broken = null;
    expect(await undo()).toMatchObject({ ok: true });
    expect(of('academy_coach_history')).toEqual([expect.objectContaining(old)]);
    expect(row().academy_joined_on).toBe('2026-05-01');
  });
});

describe('a move with no coach: nothing would tell a second press, so they are put back', () => {
  it.each([['academy_candidates.delete', false], ['academy_candidates.update', true]])('%s fails: still in, and the second press starts over', async (what, form) => {
    if (form) fromForm();
    expect(await post({ action: 'add', existing: true })).toMatchObject({ ok: true });
    const before = all();
    broken = what;
    expect(await undo()).toMatchObject({ ok: false, error: 'write_failed' });
    expect(all()).toBe(before);
    expect(row()).toMatchObject({ is_academy: true, academy_joined_on: israelToday() });
    broken = null;
    expect(await undo()).toMatchObject({ ok: true });
    expect(row().is_academy).toBe(false);
    expect(of('academy_candidates')).toHaveLength(form ? 1 : 0);
  });
});

describe('two coaches, and the pairing of today is closed already: nothing would tell a second press', () => {
  const move = async (form: boolean) => {
    if (form) fromForm();
    await post({ action: 'add', existing: true, coachIds: ['dana'] });
    of('academy_coach_history').forEach((h) => { h.ended_on = israelToday(); });
    db.tables.academy_trainee_coaches.push({ athlete_id: 'plain', coach_id: 'guy', since: '2026-09-01', created_at: '2026-09-01T08:00:00Z' });
  };
  // The link table has no `id` of its own: the test database adds one to every row it inserts.
  const sorted = () => JSON.stringify(Object.entries(db.tables).map(([table, rows]) => rows
    .map((r) => JSON.stringify(Object.entries(r).filter(([k]) => table !== 'academy_trainee_coaches' || k !== 'id').sort())).sort()));

  it.each([
    ['academy_candidates.delete', false], ['academy_candidates.update', true],
    ['academy_trainee_coaches.delete', false], ['academy_trainee_coaches.delete', true],
    ['academy_coach_history.delete', false], ['academy_coach_history.delete', true],
  ])('%s fails (a card from the form: %s): everything is back, and the second press starts over', async (what, form) => {
    await move(form);
    const before = sorted();
    broken = what;
    expect(await undo()).toMatchObject({ ok: false, error: 'write_failed' });
    expect(sorted()).toBe(before);
    broken = null;
    expect(await undo()).toEqual({ athleteId: 'plain', ok: true });
    expect(left()).toEqual([0, 0, form ? 1 : 0]);
  });

  it('the card goes first, then the coaches, then the history', async () => {
    await move(false);
    db.log.length = 0;
    await undo();
    expect(db.log.filter((q) => q.op === 'delete').map((q) => q.table)).toEqual(['academy_candidates', 'academy_trainee_coaches', 'academy_coach_history']);
  });

  it.each([
    ['added again with a coach', { is_academy: true, academy_coach_id: 'guy', academy_joined_on: '2026-12-01' }],
    ['given a coach', { academy_coach_id: 'guy' }],
  ])('%s meanwhile: the put-back does not write over it', async (_what, theirs) => {
    await move(false);
    broken = 'academy_coach_history.delete';
    meanwhile = () => Object.assign(row(), theirs);
    expect(await undo()).toMatchObject({ ok: false });
    expect(row()).toMatchObject(theirs);
    expect(of('academy_trainee_coaches')).toEqual([]);
  });

  it('the coaches cannot be read beforehand: the undo does not start', async () => {
    await move(false);
    const before = all();
    broken = 'academy_trainee_coaches.select';
    expect(await undo()).toMatchObject({ ok: false, error: 'write_failed' });
    expect(all()).toBe(before);
  });
});

describe('the shared conversation', () => {
  beforeEach(() => { vi.stubEnv('STREAM_API_KEY', 'k'); vi.stubEnv('STREAM_API_SECRET', 's'); });
  afterEach(() => { vi.unstubAllEnvs(); });
  const leaving = () => leftThread.mock.calls.map((c) => c.slice(2));

  it.each([[null], ['academy_trainee_coaches.delete']])('a coach who is only on the trainee row leaves it (fails: %s)', async (what) => {
    await post({ action: 'add', existing: true, coachIds: ['dana'] });
    db.tables.academy_trainee_coaches = db.tables.academy_trainee_coaches.filter((l) => l.athlete_id !== 'plain');
    broken = what;
    await undo();
    expect(leaving()).toEqual([['plain', ['dana']]]);
  });

  it('put back in: nobody leaves', async () => {
    fromForm();
    await post({ action: 'add', existing: true, coachIds: ['dana'] });
    of('academy_coach_history').forEach((h) => { h.ended_on = israelToday(); });
    broken = 'academy_trainee_coaches.delete';
    expect(await undo()).toMatchObject({ error: 'write_failed' });
    expect(leaving()).toEqual([]);
  });
});

describe('who is out already', () => {
  it('never moved in: already out, and nothing is written', async () => {
    const before = all();
    expect(await undo()).toMatchObject({ ok: false, error: 'already_out' });
    expect(all()).toBe(before);
  });

  it.each([[['dana']], [[]]])('moved in and taken out today (coaches %j): an undo deletes nothing of it', async (coachIds) => {
    await post({ action: 'add', existing: true, ...(coachIds.length ? { coachIds } : {}) });
    expect(await post({ action: 'remove' })).toMatchObject({ ok: true });
    const before = all();
    expect(await undo()).toMatchObject({ ok: false, error: 'already_out' });
    expect(all()).toBe(before);
  });

  it('the trainee row itself was not written: still in, nothing else was touched', async () => {
    await post({ action: 'add', existing: true, coachIds: ['dana'] });
    const before = all();
    broken = 'athletes.update';
    expect(await undo()).toMatchObject({ ok: false, error: 'write_failed' });
    expect(all()).toBe(before);
  });
});
