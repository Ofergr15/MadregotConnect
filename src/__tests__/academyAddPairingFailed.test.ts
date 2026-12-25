import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryLog } from './helpers/memory-db';
import { academyBulkDb, bulkManager } from './helpers/academy-bulk-db';

/**
 * R3-15: added to the academy, but the pairing with the coach failed. A second try answered "already in the academy" and
 * the trainee stayed without a coach. Now it is said, the trainee hears they joined, and the second try sets the coach.
 */

let failing = false;
const pairWrite = (q: QueryLog & { payload: unknown }) =>
  q.table === 'athletes' && q.op === 'update' && !!(q.payload as { academy_coach_id?: string }).academy_coach_id;
let db = academyBulkDb(() => null);
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const pushes: Array<{ to: string; kind: string }> = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async (o: { athleteId: string; kind: string }) => { pushes.push({ to: o.athleteId, kind: o.kind }); }) }));

const { runBulk } = await import('@/lib/academy/manage-server');
const { parseBulk } = await import('@/lib/academy/manage');
const post = async (body: Record<string, unknown>) => {
  const req = parseBulk({ athleteIds: ['plain'], notify: true, ...body });
  if (typeof req === 'string') throw new Error(req);
  return (await (await runBulk(req, bulkManager as never)).json()).results[0];
};
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const coachesOf = (id: string) => db.tables.academy_trainee_coaches.filter((r) => r.athlete_id === id).map((r) => r.coach_id);

beforeEach(() => {
  failing = true; pushes.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = academyBulkDb((q) => (failing && pairWrite(q) ? { message: 'timeout' } : null));
});

describe('added, but the coach was not set', () => {
  it.each([[{ coachIds: ['dana', 'guy'] }, ['dana', 'guy']], [{ coachId: 'dana' }, ['dana']]])('%j: said, and the second try sets them', async (coaches, want) => {
    expect(await post({ action: 'add', ...coaches })).toMatchObject({ ok: false, error: 'pairing_failed' });
    expect(row('plain').is_academy).toBe(true);
    // They did join, and are told so; no coach is told about a trainee they do not have.
    expect(pushes).toEqual([{ to: 'plain', kind: 'academy_joined' }]);

    pushes.length = 0;
    expect(await post({ action: 'add', ...coaches })).toMatchObject({ ok: false, error: 'pairing_failed' });
    expect(pushes).toEqual([]);

    failing = false;
    expect(await post({ action: 'add', ...coaches })).toMatchObject({ ok: true, coachId: 'dana', coachIds: want });
    expect(coachesOf('plain')).toEqual(want);
    expect(pushes).toEqual([{ to: 'plain', kind: 'academy_coach_assigned' }, ...want.map((to) => ({ to, kind: 'academy_trainee_assigned' }))]);
  });

  it('a move-in: its card is closed on the first try, and the second one sets the coach', async () => {
    expect(await post({ action: 'add', existing: true, coachIds: ['dana'] })).toMatchObject({ error: 'pairing_failed' });
    expect(db.tables.academy_candidates).toHaveLength(1);
    expect(db.tables.academy_candidates[0]).toMatchObject({ athlete_id: 'plain', source: 'existing' });
    failing = false;
    expect(await post({ action: 'add', existing: true, coachIds: ['dana'] })).toMatchObject({ ok: true, coachIds: ['dana'] });
    expect(await post({ action: 'add', existing: true, coachIds: ['dana'] })).toMatchObject({ ok: true, unchanged: true });
    expect(db.tables.academy_candidates).toHaveLength(1);
  });

  it('bringing somebody back: the second try sets the coach they had', async () => {
    db.tables.academy_coach_history.push({ id: 'h2', athlete_id: 'plain', coach_id: 'guy', started_on: '2026-05-01', ended_on: '2026-09-09' });
    expect(await post({ action: 'restore' })).toMatchObject({ error: 'pairing_failed' });
    failing = false;
    expect(await post({ action: 'restore' })).toMatchObject({ ok: true, coachIds: ['guy'] });
    expect(row('plain').academy_coach_id).toBe('guy');
  });
});

describe('undoing the move after a coach was set by a second try', () => {
  const HOW = [{ action: 'add' }, { action: 'add', existing: true }];

  it.each(HOW)('%j: joined on another day, a coach only today: not a move of today', async (how) => {
    failing = false;
    Object.assign(row('plain'), { is_academy: true, academy_joined_on: '2026-05-01' });
    expect(await post({ ...how, coachIds: ['dana'] })).toMatchObject({ ok: true, coachIds: ['dana'] });
    expect(await post({ action: 'undoMove' })).toMatchObject({ ok: false, error: 'not_undoable' });
    expect(row('plain').is_academy).toBe(true);
    expect(coachesOf('plain')).toEqual(['dana']);
  });

  it('the same for "restore", with the coach they had', async () => {
    failing = false;
    Object.assign(row('plain'), { is_academy: true, academy_joined_on: '2026-05-01' });
    db.tables.academy_coach_history.push({ id: 'h2', athlete_id: 'plain', coach_id: 'guy', started_on: '2026-05-01', ended_on: '2026-09-09' });
    expect(await post({ action: 'restore' })).toMatchObject({ ok: true, coachIds: ['guy'] });
    expect(await post({ action: 'undoMove' })).toMatchObject({ ok: false, error: 'not_undoable' });
    expect(coachesOf('plain')).toEqual(['guy']);
  });

  it.each(HOW)('%j: joined today and the coach set by the second try: still undone', async (how) => {
    expect(await post({ ...how, coachIds: ['dana'] })).toMatchObject({ error: 'pairing_failed' });
    failing = false;
    expect(await post({ ...how, coachIds: ['dana'] })).toMatchObject({ ok: true });
    expect(await post({ action: 'undoMove' })).toMatchObject({ ok: true });
    expect(row('plain').is_academy).toBe(false);
    expect(coachesOf('plain')).toEqual([]);
  });

  it.each([[true, 'undone'], [false, 'refused']])('moved back in today, after an earlier time here (a card from then: %s): %s, and the first join date stays', async (hadCard) => {
    // With a card from before, closing it is the move's own mark. With none, the card opened today could be anybody's.
    if (hadCard) db.tables.academy_candidates.push({ id: 'c1', name: 'Plain', source: 'instagram', athlete_id: 'plain', accepted_at: null, archived_at: null, created_at: '2026-04-20T08:00:00Z' });
    Object.assign(row('plain'), { academy_joined_on: '2026-05-01' });
    db.tables.academy_coach_history.push({ id: 'h2', athlete_id: 'plain', coach_id: 'guy', started_on: '2026-05-01', ended_on: '2026-09-09' });
    const move = { action: 'add', existing: true, coachIds: ['dana'] };
    expect(await post(move)).toMatchObject({ error: 'pairing_failed' });
    failing = false;
    expect(await post(move)).toMatchObject({ ok: true });
    expect(await post({ action: 'undoMove' })).toMatchObject(hadCard ? { ok: true } : { ok: false, error: 'not_undoable' });
    expect(row('plain')).toMatchObject({ is_academy: !hadCard, academy_joined_on: '2026-05-01' });
  });
});

describe('a member who has a coach is not changed by "add"', () => {
  beforeEach(() => { failing = false; });
  it('not to another coach, and not down to fewer', async () => {
    db.tables.academy_trainee_coaches = db.tables.academy_trainee_coaches.filter((r) => r.coach_id !== 'guy');
    expect(await post({ action: 'add', athleteIds: ['t1'], coachIds: ['guy'] })).toMatchObject({ ok: false, error: 'already_member' });
    expect(coachesOf('t1')).toEqual(['dana']);
  });
  // The second try writes the whole set: without this, a coach nobody could read would be dropped from it.
  it('their coaches not read: said, and nothing is written', async () => {
    // Not the check that the table is there, which asks for athlete_id alone.
    db = academyBulkDb((q) => (q.table === 'academy_trainee_coaches' && q.op === 'select' && !!q.columns?.includes('coach_id') ? { message: 'timeout' } : null));
    db.tables.academy_trainee_coaches.push({ athlete_id: 'plain', coach_id: 'third', since: '2026-05-01' });
    Object.assign(row('plain'), { is_academy: true, academy_coach_id: 'dana' });
    expect(await post({ action: 'add', coachIds: ['dana', 'guy'] })).toMatchObject({ ok: false, error: 'pairing_failed' });
    expect(coachesOf('plain')).toEqual(['third']);
    expect(pushes).toEqual([]);
  });
  it('an applicant who was not approved is not given one either', async () => {
    Object.assign(row('plain'), { is_academy: true, approved: false, status: 'invited' });
    expect(await post({ action: 'add', coachIds: ['dana'] })).toMatchObject({ ok: false, error: 'already_member' });
    expect(coachesOf('plain')).toEqual([]);
  });
});
