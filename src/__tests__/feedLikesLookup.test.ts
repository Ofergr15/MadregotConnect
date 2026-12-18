import { describe, expect, it } from 'vitest';
import { feedItemForActivity, likedActivityIds } from '@/lib/feed/likes';
import { interactorId, withoutHiddenInteractors } from '@/lib/feed/test-account-filter';

// The activity → feed item → like lookups, and the row filter behind the like/comment lists. Synthetic data only.

type Row = Record<string, unknown>;

/** Applies eq / in / is(null) / order for real, so a dropped filter changes the answer. */
const fakeDb = (tables: Record<string, Row[]>, failing: string[] = []) => {
  const reads: string[] = [];
  const from = (table: string) => {
    reads.push(table);
    let rows = [...(tables[table] ?? [])];
    const error = failing.includes(table) ? { message: `${table} down` } : null;
    const list = () => ({ data: error ? null : rows, error });
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q; },
      in: (k: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[k])); return q; },
      is: (k: string, v: unknown) => { rows = rows.filter((r) => (r[k] ?? null) === v); return q; },
      order: (k: string, o: { ascending: boolean }) => {
        rows.sort((a, b) => String(a[k]).localeCompare(String(b[k])) * (o.ascending ? 1 : -1));
        return q;
      },
      limit: (n: number) => { rows = rows.slice(0, n); return q; },
      maybeSingle: async () => ({ data: error ? null : rows[0] ?? null, error }),
      returns: async () => list(),
    };
    return q;
  };
  return { client: { from } as never, reads };
};

const item = (id: string, activity_id: string, over: Row = {}): Row => ({
  id, activity_id, type: 'activity', author_athlete_id: 'runner', occurred_at: '2026-03-10T06:00:00Z', deleted_at: null, ...over,
});

describe('feedItemForActivity', () => {
  it('finds the run\'s item and its author', async () => {
    const db = fakeDb({ feed_items: [item('i-other', 'a2'), item('i1', 'a1')] });
    expect(await feedItemForActivity(db.client, 'a1')).toEqual({ id: 'i1', authorAthleteId: 'runner' });
  });

  it('skips a deleted item and one that is not the run\'s own card', async () => {
    const db = fakeDb({
      feed_items: [item('gone', 'a1', { deleted_at: '2026-03-11T00:00:00Z' }), item('badge', 'a1', { type: 'achievement' })],
    });
    expect(await feedItemForActivity(db.client, 'a1')).toBeNull();
  });

  it('takes the earliest when a run has two', async () => {
    const db = fakeDb({ feed_items: [item('late', 'a1', { occurred_at: '2026-03-12T06:00:00Z' }), item('early', 'a1')] });
    expect((await feedItemForActivity(db.client, 'a1'))?.id).toBe('early');
  });

  it('keeps an authorless item, and is null when the read fails', async () => {
    const tables = { feed_items: [item('i1', 'a1', { author_athlete_id: null })] };
    expect(await feedItemForActivity(fakeDb(tables).client, 'a1')).toEqual({ id: 'i1', authorAthleteId: null });
    expect(await feedItemForActivity(fakeDb(tables, ['feed_items']).client, 'a1')).toBeNull();
  });
});

describe('likedActivityIds', () => {
  const tables = {
    feed_items: [item('i1', 'a1'), item('i2', 'a2'), item('i3', 'a3', { deleted_at: '2026-03-11T00:00:00Z' })],
    feed_likes: [
      { feed_item_id: 'i1', athlete_id: 'me' },
      { feed_item_id: 'i2', athlete_id: 'mate' },
      { feed_item_id: 'i3', athlete_id: 'me' },
    ],
  };

  it('returns activity ids, only for this athlete\'s likes on live items', async () => {
    expect(await likedActivityIds(fakeDb(tables).client, 'me', ['a1', 'a2', 'a3'])).toEqual(new Set(['a1']));
  });

  it('looks only at the activities it was asked about', async () => {
    expect(await likedActivityIds(fakeDb(tables).client, 'me', ['a2'])).toEqual(new Set());
  });

  it('reads nothing for an empty page, and no likes when no run has an item', async () => {
    const empty = fakeDb(tables);
    expect(await likedActivityIds(empty.client, 'me', [])).toEqual(new Set());
    expect(empty.reads).toEqual([]);
    const old = fakeDb(tables);
    expect(await likedActivityIds(old.client, 'me', ['before-the-feed'])).toEqual(new Set());
    expect(old.reads).toEqual(['feed_items']);
  });

  it('answers null, not an empty set, when either read fails', async () => {
    expect(await likedActivityIds(fakeDb(tables, ['feed_items']).client, 'me', ['a1'])).toBeNull();
    expect(await likedActivityIds(fakeDb(tables, ['feed_likes']).client, 'me', ['a1'])).toBeNull();
  });
});

describe('interactorId', () => {
  it('reads the column first, then the joined athlete', () => {
    expect(interactorId({ athlete_id: 'col', athletes: { id: 'join' } })).toBe('col');
    expect(interactorId({ athletes: { id: 'join' } })).toBe('join');
  });

  it('is null for a row that names nobody', () => {
    for (const row of [null, undefined, {}, { athletes: null }, { athlete_id: null, athletes: { id: null } }]) {
      expect(interactorId(row)).toBeNull();
    }
  });
});

describe('withoutHiddenInteractors', () => {
  const rows = [{ athlete_id: 'a' }, { athletes: { id: 'test' } }, { athletes: null }, { athlete_id: 'b' }];

  it('drops hidden athletes in either row shape and keeps the order and the unnamed rows', () => {
    expect(withoutHiddenInteractors<unknown>(rows, new Set(['test', 'b']))).toEqual([rows[0], rows[2]]);
  });

  it('hands back the same array when nobody is hidden', () => {
    expect(withoutHiddenInteractors<unknown>(rows, new Set())).toBe(rows);
  });
});
