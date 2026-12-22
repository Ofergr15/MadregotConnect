import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T121 — the write side: with `pack_feed_audience` on, a message to one pack is written as that
 * pack's post (payload.audienceGroupId + group_id + visibility 'group'), and folds only into the
 * same pack's twin. Off: exactly the old club-wide row.
 */

const PACK = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
let flagOn = false;
vi.mock('@/lib/features/server', () => ({
  readEnablementRows: async () => ({
    rows: [{ feature: 'pack_feed_audience', scope_type: 'club', scope_id: '*', enabled: flagOn }], // 23.12: on by default, so off is an off row
    failed: false,
  }),
}));

const inserts: Record<string, unknown>[] = [];
const twinFilters: unknown[][] = [];
function db() {
  return {
    from: () => {
      const ops: unknown[][] = [];
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'is', 'gte', 'limit']) b[m] = (...a: unknown[]) => { ops.push([m, ...a]); return b; };
      b.maybeSingle = () => b;
      b.insert = (row: Record<string, unknown>) => { inserts.push(row); return Promise.resolve({ error: null }); };
      b.then = (res: (v: unknown) => unknown) => {
        if (ops.some((o) => o[0] === 'gte')) twinFilters.push(...ops.filter((o) => String(o[1]).startsWith('payload->>audienceGroupId')));
        return Promise.resolve({ data: null, error: null }).then(res);
      };
      return b;
    },
  };
}

const { publishAnnouncement } = await import('@/lib/feed/announce');
const send = (n: Record<string, unknown>) => publishAnnouncement(db() as never, { id: 'n1', kind: 'custom', schedule_type: 'now', title_he: 'אימון', body_he: 'מחר', ...n });

beforeEach(() => { flagOn = false; inserts.length = 0; twinFilters.length = 0; });

describe('T121: publishAnnouncement', () => {
  it('flag off: a pack message is the old club-wide post', async () => {
    await send({ audience_type: 'group', audience_id: PACK });
    expect(inserts).toHaveLength(1);
    expect(inserts[0].payload).toEqual({ notificationId: 'n1' });
    expect(inserts[0]).not.toHaveProperty('group_id');
    expect(inserts[0]).not.toHaveProperty('visibility');
  });

  it('flag on: a pack message is that pack\'s post, folded only into the same pack', async () => {
    flagOn = true;
    await send({ audience_type: 'group', audience_id: PACK });
    expect(inserts[0].payload).toEqual({ notificationId: 'n1', audienceGroupId: PACK });
    expect(inserts[0]).toMatchObject({ group_id: PACK, visibility: 'group', author_athlete_id: null, type: 'announcement' });
    expect(twinFilters).toEqual([['eq', 'payload->>audienceGroupId', PACK]]);
  });

  it('flag on: a message to everyone stays club-wide and never folds into a pack post', async () => {
    flagOn = true;
    await send({ audience_type: 'all', audience_id: null });
    expect(inserts[0].payload).toEqual({ notificationId: 'n1' });
    expect(twinFilters).toEqual([['is', 'payload->>audienceGroupId', null]]);
  });

  it('FU1: flag on, the send\'s message id rides on every pack copy (staff see it once)', async () => {
    flagOn = true;
    await send({ audience_type: 'group', audience_id: PACK, message_id: 'm-1' });
    expect(inserts[0].payload).toEqual({ notificationId: 'n1', audienceGroupId: PACK, messageId: 'm-1' });
  });

  it('FU1: a club-wide post never carries a message id', async () => {
    flagOn = true;
    await send({ audience_type: 'all', audience_id: null, message_id: 'm-1' });
    expect(inserts[0].payload).toEqual({ notificationId: 'n1' });
  });
});
