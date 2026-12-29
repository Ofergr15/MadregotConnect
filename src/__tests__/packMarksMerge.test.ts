import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeAthleteRows } from '@/lib/auth/merge-athletes';
import { createMemoryDb } from './helpers/memory-db';

/** Two rows of one person become one: a result they hid from the pack stays hidden, and a range they set stays theirs. docs/contracts/pack-pace-view.md. */
const { withApple } = vi.hoisted(() => ({ withApple: { on: false } }));
vi.mock('@/lib/auth/merge-apple', () => ({ planMerge: async () => (withApple.on ? 'with-apple' : 'as-before'), mergeWithApple: async () => 'merged' }));
const [DUP, REAL, OTHER, RUN, RUN2, PACK, PACK2] = [1, 2, 3, 4, 5, 6, 7].map((n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`);
let db: ReturnType<typeof createMemoryDb>;
let failing = 0;
let merged = true;
let beforeWrite: null | (() => void) = null;
const put = (key: string, value: unknown = { v: 1 }) => db.tables.app_settings.push({ key, value: JSON.stringify(value), updated_at: '2026-12-01T00:00:00.000Z' });
const keys = () => db.tables.app_settings.map((r) => r.key).sort();
const entry = (by: string | null, from = '2026-12-02') => ({ from, steady: 12, repeats: 3, by, at: '2026-12-01T00:00:00.000Z' });
const byOf = (pack: string) => (JSON.parse(db.tables.app_settings.find((r) => r.key === `pack_pace_range:${pack}`)!.value as string) as Array<{ by: string | null }>).map((e) => e.by);
const merge = (more: object = {}) => mergeAthleteRows(db.client as never, { duplicateId: DUP, realId: REAL, reason: 'test', ...more });

beforeEach(() => {
  failing = 0; merged = true; withApple.on = false; beforeWrite = null;
  db = createMemoryDb({
    schema: { athletes: ['id', 'is_academy', 'academy_band_id', 'academy_joined_on', 'academy_training_since', 'academy_pace_offset_sec', 'academy_coach_id'], app_settings: ['key', 'value', 'updated_at'] },
    unique: { app_settings: [['key']] },
    fail: (q) => {
      if (q.table !== 'app_settings' || q.op === 'select') return null;
      const now = beforeWrite; beforeWrite = null; now?.();
      return failing-- > 0 ? { code: '57014', message: 'timeout' } : null;
    },
  });
  (db.client as unknown as { rpc: unknown }).rpc = async () => ({ data: merged ? { merged: true } : { skipped: 'no_duplicate' }, error: null });
  vi.restoreAllMocks();
  for (const m of ['error', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

describe('after a merge', () => {
  it.each([['the ordinary way', false], ['with the Apple sign-in', true]])('%s: the hidden marks and the range go to the row that stays, and nobody else\'s', async (_n, apple) => {
    withApple.on = apple;
    put(`pack_hidden:${DUP}:${RUN}`); put(`pack_hidden:${OTHER}:${RUN2}`); put(`pack_pace_range:${PACK}`, [entry(DUP), entry(OTHER, '2026-12-05')]); put(`pack_pace_range:${PACK2}`, [entry(OTHER)]);
    expect(await merge(apple ? { moveApple: true } : {})).toEqual({ merged: true });
    expect(keys()).toEqual([`pack_hidden:${REAL}:${RUN}`, `pack_hidden:${OTHER}:${RUN2}`, `pack_pace_range:${PACK}`, `pack_pace_range:${PACK2}`].sort());
    expect([byOf(PACK), byOf(PACK2)]).toEqual([[REAL, OTHER], [OTHER]]);
  });
  it('both rows had the mark: one stays', async () => {
    put(`pack_hidden:${DUP}:${RUN}`); put(`pack_hidden:${REAL}:${RUN}`);
    await merge();
    expect(keys()).toEqual([`pack_hidden:${REAL}:${RUN}`]);
  });
  it('one failed write is tried again and carries on; two do not undo the merge, and no mark is lost', async () => {
    put(`pack_hidden:${DUP}:${RUN}`); put(`pack_hidden:${DUP}:${RUN2}`); failing = 1;
    expect(await merge()).toEqual({ merged: true });
    expect(keys()).toEqual([`pack_hidden:${REAL}:${RUN}`, `pack_hidden:${REAL}:${RUN2}`].sort());
    put(`pack_hidden:${DUP}:${PACK}`); failing = 2;
    expect(await merge()).toEqual({ merged: true });
    expect(keys()).toContain(`pack_hidden:${DUP}:${PACK}`);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('pack marks'), '57014');
  });
  it('somebody saved the range at that moment: their save stays, with the id moved in it', async () => {
    put(`pack_pace_range:${PACK}`, [entry(DUP)]);
    beforeWrite = () => Object.assign(db.tables.app_settings[0], { value: JSON.stringify([entry(DUP), entry(OTHER, '2026-12-09')]), updated_at: '2026-12-08T00:00:00.000Z' });
    await merge();
    expect(byOf(PACK)).toEqual([REAL, OTHER]);
  });
  it('nothing was merged: nothing moves', async () => {
    put(`pack_hidden:${DUP}:${RUN}`); merged = false;
    expect(await merge()).toEqual({ merged: false });
    expect(keys()).toEqual([`pack_hidden:${DUP}:${RUN}`]);
  });
});
