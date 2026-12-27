import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryLog } from './helpers/memory-db';
import { academyBulkDb, bulkManager } from './helpers/academy-bulk-db';

/**
 * R3-16: a removal that failed halfway answered "removed": the trainee was out of the academy but still on a coach's list,
 * and removing again answered "not a member". Now the pairing ends first and the flag goes last, so whatever failed, the
 * trainee is still a member, the answer is a failure, and the same removal again finishes it.
 */

type Q = QueryLog & { payload: unknown };
let fail: (q: Q) => boolean = () => false;
let db = academyBulkDb(() => null);
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const pushes: Array<{ to: string; kind: string }> = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(async (o: { athleteId: string; kind: string }) => { pushes.push({ to: o.athleteId, kind: o.kind }); }) }));
const removed = vi.fn(async (_o: { athleteId: string }) => {});
vi.mock('@/lib/academy/loop-notify', () => ({ notifyRemoved: (o: { athleteId: string }) => removed(o), notifyBandSet: async () => {} }));

const { runBulk } = await import('@/lib/academy/manage-server');
const { parseBulk } = await import('@/lib/academy/manage');
const remove = async (id = 't1') => (await (await runBulk(parseBulk({ action: 'remove', athleteIds: [id] }) as never, bulkManager as never)).json()).results[0];
const row = (id: string) => db.tables.athletes.find((a) => a.id === id)!;
const clean = () => {
  expect(row('t1')).toMatchObject({ is_academy: false, academy_coach_id: null });
  expect(db.tables.academy_trainee_coaches).toEqual([]);
  expect(db.tables.academy_slots[0].active_to).toBeTruthy();
  expect(db.tables.academy_coach_history).toHaveLength(1);
  expect(db.tables.academy_coach_history[0].ended_on).toBeTruthy();
};

const STEPS: Array<[string, (q: Q) => boolean]> = [
  ['the history', (q) => q.table === 'academy_coach_history' && q.op === 'update'],
  ['the slots', (q) => q.table === 'academy_slots'],
  ['the first coach', (q) => q.table === 'athletes' && q.op === 'update' && 'academy_coach_id' in (q.payload as object)],
  ['the coach list', (q) => q.table === 'academy_trainee_coaches' && q.op === 'delete'],
  ['the membership itself', (q) => q.table === 'athletes' && q.op === 'update' && 'is_academy' in (q.payload as object)],
];

beforeEach(() => {
  fail = () => false; pushes.length = 0; removed.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  db = academyBulkDb((q) => (fail(q) ? { message: 'timeout' } : null));
});

describe('a removal that fails halfway', () => {
  it.each(STEPS)('%s was not written: a failure, still a member, and the second try finishes', async (_n, step) => {
    fail = step;
    expect(await remove()).toMatchObject({ ok: false, error: 'write_failed' });
    expect(row('t1').is_academy).toBe(true);
    expect(removed).not.toHaveBeenCalled();
    fail = () => false;
    expect(await remove()).toMatchObject({ ok: true });
    clean();
    // Everyone hears it once over the two tries.
    expect(removed).toHaveBeenCalledTimes(1);
    expect(pushes).toEqual([{ to: 'dana', kind: 'academy_trainee_removed' }, { to: 'guy', kind: 'academy_trainee_removed' }]);
  });

  it('nothing failed: as before', async () => {
    expect(await remove()).toEqual({ athleteId: 't1', ok: true });
    clean();
    expect(pushes.map((p) => p.to)).toEqual(['dana', 'guy']);
  });

  it('an old half removal, out of the academy and still on the coaches\' lists, is finished quietly', async () => {
    row('t1').is_academy = false;
    expect(await remove()).toMatchObject({ ok: true });
    clean();
    expect(removed).not.toHaveBeenCalled();
    expect(pushes).toEqual([]);
  });

  it('somebody who is not a member and has no coach is still "not a member"', async () => {
    expect(await remove('plain')).toEqual({ athleteId: 'plain', ok: false, error: 'not_member' });
  });
});
