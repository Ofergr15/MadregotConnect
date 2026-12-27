import { beforeEach, describe, expect, it } from 'vitest';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { loadFeedContext } from '@/lib/feed/context';
import { hiddenInteractorsFor } from '@/lib/feed/test-account-filter';
import { clearYouthCache } from '@/lib/youth/world';

// EFFICIENCY Q7 item 1 (no behaviour change): /api/feed hands its own visibility to
// loadFeedContext instead of rebuilding it, and callerVisibility sends its three reads at once.

type Row = Record<string, unknown>;

/** A PostgREST stand-in that applies `eq` and logs when each read starts and ends. */
function fakeDb(tables: Record<string, Row[]>, delayMs = 5) {
  const log: string[] = [];
  const reads: Array<{ table: string; cols: string }> = [];
  const client = {
    from(table: string) {
      let rows = tables[table] ?? [];
      let cols = '';
      const chain: Record<string, unknown> = {
        select: (c: string) => { cols = c; return chain; },
        eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return chain; },
        in: (k: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[k])); return chain; },
        is: () => chain, order: () => chain, limit: () => chain, range: () => chain,
        then(ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) {
          const key = `${table}(${cols})`;
          reads.push({ table, cols });
          log.push(`start ${key}`);
          return new Promise((r) => setTimeout(r, delayMs))
            .then(() => { log.push(`end ${key}`); return { data: rows, error: null }; })
            .then(ok, bad);
        },
      };
      return chain;
    },
  };
  return { client, log, reads };
}

const athletes: Row[] = [
  { id: 'me', is_test_account: false, approved: true },
  { id: 'tester', is_test_account: true, approved: true },
  { id: 'waiting', is_test_account: false, approved: false },
  { id: 'other', is_test_account: false, approved: true },
];

beforeEach(() => clearYouthCache());

describe('callerVisibility: the three reads go out together', () => {
  it('the pending and youth reads start before the test-id read has returned', async () => {
    const { client, log } = fakeDb({ athletes });
    await callerVisibility(client as never, { athleteId: 'me', isStaff: false });
    const testEnd = log.indexOf('end athletes(id, is_test_account)');
    expect(testEnd).toBeGreaterThan(-1);
    expect(log.indexOf('start athletes(id)')).toBeLessThan(testEnd);
    expect(log.indexOf('start athletes(id, is_youth)')).toBeLessThan(testEnd);
  });

  it('same answer: test accounts and pending runners hidden, never the viewer', async () => {
    const { client } = fakeDb({ athletes });
    const vis = await callerVisibility(client as never, { athleteId: 'me', isStaff: false });
    expect([...vis.hidden].sort()).toEqual(['tester', 'waiting']);
    expect(vis.scope).toBeNull();
    expect(vis.sees('other')).toBe(true);
    expect(vis.sees('tester')).toBe(false);
    // Given test ids, there is no test-id read at all (as before).
    const second = fakeDb({ athletes });
    const given = await callerVisibility(second.client as never, { athleteId: 'me', isStaff: false }, new Set(['tester']));
    expect([...given.hidden].sort()).toEqual(['tester', 'waiting']);
    expect(second.reads.some((r) => r.cols === 'id, is_test_account')).toBe(false);
  });

  it('staff: nothing hidden, and no pending or youth read', async () => {
    const { client, reads } = fakeDb({ athletes });
    const vis = await callerVisibility(client as never, { athleteId: 'me', isStaff: true });
    expect(vis.hidden.size).toBe(0);
    expect(reads.map((r) => r.cols)).toEqual(['id, is_test_account']);
  });
});

describe('loadFeedContext({ hidden }): the route\'s own visibility, not a second one', () => {
  const tables = () => ({
    athletes,
    feed_likes: [
      { feed_item_id: 'i1', athlete_id: 'tester', created_at: '2026-12-20T06:00:00Z', athletes: { id: 'tester', name: 'Test', avatar_url: null } },
      { feed_item_id: 'i1', athlete_id: 'other', created_at: '2026-12-20T05:00:00Z', athletes: { id: 'other', name: 'Other', avatar_url: null } },
    ],
    feed_comments: [],
  });
  const viewer = { athleteId: 'me', isStaff: false };

  it('the same context as reading it again, with fewer athlete reads', async () => {
    const before = fakeDb(tables());
    const rebuilt = await loadFeedContext(before.client as never, [{ id: 'i1' }], viewer);

    clearYouthCache();
    const after = fakeDb(tables());
    const vis = await callerVisibility(after.client as never, viewer);
    const routeReads = after.reads.length;
    const reused = await loadFeedContext(after.client as never, [{ id: 'i1' }], viewer, { hidden: vis.hidden });

    expect(reused).toEqual(rebuilt);
    // The test account's like is dropped on both paths: the set passed in is the one it rebuilt.
    expect(reused.likersByItem?.get('i1')?.map((l) => l.name)).toEqual(['Other']);
    const athleteReads = (rs: typeof before.reads) => rs.filter((r) => r.table === 'athletes').length;
    expect(athleteReads(after.reads.slice(routeReads))).toBeLessThan(athleteReads(before.reads));
  });

  it('the set passed equals what hiddenInteractorsFor reads, member and staff', async () => {
    for (const v of [viewer, { athleteId: 'me', isStaff: true }]) {
      clearYouthCache();
      const { client } = fakeDb({ athletes });
      const vis = await callerVisibility(client as never, v);
      const passed = v.isStaff ? new Set<string>() : vis.hidden;
      clearYouthCache();
      expect([...passed].sort()).toEqual([...(await hiddenInteractorsFor(fakeDb({ athletes }).client as never, v))].sort());
    }
  });
});
