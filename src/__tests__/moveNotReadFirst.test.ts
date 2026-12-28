import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';

/** The pack somebody is moved from decides which pack their earlier runs stay with. Not read = nothing is moved. */
const queue: Array<() => unknown> = [];
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (fn: () => unknown) => { queue.push(fn); } }));
const followed = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));
vi.mock('@/lib/groups/pack-move', () => ({ afterPackMove: followed }));
const { writePackMove } = await import('@/lib/groups/write-pack-move');

let db: ReturnType<typeof createMemoryDb>;
let broken = false;
const move = () => writePackMove(db.client as never, { athleteId: 'a', toGroupId: 'g2', byAthleteId: 'coach', columns: 'id, group_id' });
beforeEach(() => {
  broken = false; queue.length = 0; followed.mockClear();
  db = createMemoryDb({
    schema: { athletes: ['id', 'coach_id', 'group_id', 'pending_group_id', 'pending_group_from'] },
    fail: (q) => (broken && q.op === 'select' ? { code: '57014', message: 'timeout' } : null),
  });
  db.tables.athletes.push({ id: 'a', coach_id: COACH_ID, group_id: 'g1', pending_group_id: null, pending_group_from: null });
});

describe('a move whose starting pack was not read', () => {
  it('is an error, and the member stays where they are', async () => {
    broken = true;
    expect(await move()).toMatchObject({ row: null, moved: false, error: { code: '57014' } });
    expect(db.tables.athletes[0].group_id).toBe('g1');
    expect(queue).toHaveLength(0);
  });
  it('when it was read, the move keeps the pack they came from', async () => {
    expect(await move()).toMatchObject({ error: null, moved: true });
    await Promise.all(queue.map((f) => f()));
    expect(followed.mock.calls[0][1]).toMatchObject({ fromGroupId: 'g1', toGroupId: 'g2' });
  });
});
