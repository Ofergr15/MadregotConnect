import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { mergeAthleteRows } from '@/lib/auth/merge-athletes';
import { APPROVALS, DECISION_COLS } from '@/lib/result-approval/store';

/** Two rows of one person become one: what was decided about their results goes along. The real merge helper, an in-memory DB. */
const [DUP, REAL, OTHER] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
const ATHLETES = ['id', 'is_academy', 'academy_band_id', 'academy_joined_on', 'academy_training_since', 'academy_pace_offset_sec', 'academy_coach_id'];
type Row = Record<string, unknown>;
let db: ReturnType<typeof createMemoryDb>;
let failing = 0;
let merged = true;
function setup(withTable = true) {
  failing = 0; merged = true;
  db = createMemoryDb({
    schema: { athletes: ATHLETES, ...(withTable ? { [APPROVALS]: DECISION_COLS.split(', ') } : {}) },
    unique: { [APPROVALS]: [['table_key', 'bucket_key', 'result_key']] },
    fail: (q) => (q.table === APPROVALS && q.op === 'update' && failing-- > 0 ? { code: '57014', message: 'timeout' } : null),
  });
  (db.client as unknown as { rpc: unknown }).rpc = async () => ({ data: merged ? { merged: true } : { skipped: 'no_duplicate' }, error: null });
}
const put = (id: string, athlete_id: string, result_key: string, over: Row = {}) => db.tables[APPROVALS].push({
  id, version: 1, table_key: 'records', bucket_key: '10k', athlete_id, runner_name: null, result_key, activity_id: null, start_at: null, distance_m: null, duration_s: null,
  seconds: 2400, from_segment: false, status: 'approved', origin: 'new', waiting_since: '2026-12-01T00:00:00Z', decided_at: '2026-12-02T00:00:00Z', decided_by: null, ...over });
const merge = () => mergeAthleteRows(db.client as never, { duplicateId: DUP, realId: REAL, reason: 'test' });
const rows = () => Object.fromEntries(db.tables[APPROVALS].map((r) => [r.id, [r.athlete_id, r.result_key, r.status]]));
const stated = (id: string) => `stated:${id}:2400:2026-11-01`;

beforeEach(() => { vi.restoreAllMocks(); setup(); for (const m of ['error', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {}); });

describe('after a merge', () => {
  it('runs and stated times go to the row that stays; somebody else is left alone', async () => {
    put('a', DUP, 'run:x'); put('b', DUP, stated(DUP), { status: 'rejected' }); put('c', OTHER, stated(OTHER));
    expect(await merge()).toEqual({ merged: true });
    expect(rows()).toEqual({ a: [REAL, 'run:x', 'approved'], b: [REAL, stated(REAL), 'rejected'], c: [OTHER, stated(OTHER), 'approved'] });
  });
  it.each([
    ['the later decision keeps the key', { status: 'rejected', decided_at: '2026-12-05T00:00:00Z' }, {}, 'dup'],
    ['the one that is there is later', {}, { status: 'rejected', decided_at: '2026-12-05T00:00:00Z' }, 'real'],
    ['a decision before one that waits', {}, { status: 'waiting', decided_at: null }, 'dup'],
    ['the one that is there does not wait', { status: 'waiting', decided_at: null }, {}, 'real'],
  ])('both had stated the same time: %s', async (_what, ofDup, ofReal, keeps) => {
    put('dup', DUP, stated(DUP), ofDup); put('real', REAL, stated(REAL), ofReal);
    const was = Object.fromEntries(db.tables[APPROVALS].map((r) => [r.id, r.status]));
    await merge();
    const other = keeps === 'dup' ? 'real' : 'dup';
    expect(rows()).toEqual({
      [keeps]: [REAL, stated(REAL), was[keeps]],
      [other]: [REAL, `${stated(REAL)}:merged:${other}`, was[other] === 'waiting' ? 'withdrawn' : was[other]],
    });
  });
  it('one failed write is tried again and carries on; two failures do not undo the merge', async () => {
    put('a', DUP, 'run:x'); put('b', DUP, stated(DUP)); failing = 1;
    expect(await merge()).toEqual({ merged: true });
    expect(rows()).toEqual({ a: [REAL, 'run:x', 'approved'], b: [REAL, stated(REAL), 'approved'] });
    put('c', DUP, 'run:y'); failing = 2;
    expect(await merge()).toEqual({ merged: true });
    expect(rows().c[0]).toBe(DUP);
  });
  it('no table yet: the merge is as before, and nothing is said', async () => {
    setup(false);
    expect(await merge()).toEqual({ merged: true });
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining('result approvals'), expect.anything());
  });
  it('nothing was merged: nothing moves', async () => {
    put('a', DUP, 'run:x'); merged = false;
    expect(await merge()).toEqual({ merged: false });
    expect(rows().a[0]).toBe(DUP);
  });
});
