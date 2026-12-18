import { describe, it, expect, vi } from 'vitest';
import { loadAthleteFeeds } from '../data-feed-server';
import { DATA_FEED_COLUMNS, DATA_FEED_COLUMNS_FALLBACK } from '../data-feed';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

type Result = { data: unknown; error: unknown };

/** A db whose `athletes` select resolves each call from `results`, recording the columns asked for. */
function fakeDb(results: Array<Result | Error>) {
  const selects: string[] = [];
  let i = 0;
  const db = {
    from: vi.fn(() => ({
      select: (cols: string) => {
        selects.push(cols);
        return {
          eq: () => ({
            maybeSingle: async () => {
              const r = results[i++];
              if (r instanceof Error) throw r;
              return r;
            },
          }),
        };
      },
    })),
  };
  return { db: db as never, selects };
}

const missingColumn = { code: '42703', message: 'column athletes.garmin_last_sync_at does not exist' };

describe('loadAthleteFeeds', () => {
  it('decides run, night and watch from the full-column row', async () => {
    const { db, selects } = fakeDb([{ data: { garmin_auth: true, garmin_last_sync_at: daysAgo(0) }, error: null }]);
    const feeds = await loadAthleteFeeds(db, 'a1', NOW);
    expect(selects).toEqual([DATA_FEED_COLUMNS]);
    expect(feeds.run).toEqual({ kind: 'ok', provider: 'garmin' });
    expect(feeds.night).toEqual({ kind: 'ok', provider: 'garmin' });
    expect(feeds.canWatch).toBe(true);
  });

  it('reports a stale Garmin feed after three days without a sync', async () => {
    const { db } = fakeDb([{ data: { garmin_auth: true, garmin_last_sync_at: daysAgo(5) }, error: null }]);
    const feeds = await loadAthleteFeeds(db, 'a1', NOW);
    expect(feeds.run).toEqual({ kind: 'stale', provider: 'garmin', days: 5 });
  });

  it('falls back to the pre-101 columns while the migration is unapplied', async () => {
    const { db, selects } = fakeDb([
      { data: null, error: missingColumn },
      { data: { garmin_auth: true }, error: null },
    ]);
    const feeds = await loadAthleteFeeds(db, 'a1', NOW);
    expect(selects).toEqual([DATA_FEED_COLUMNS, DATA_FEED_COLUMNS_FALLBACK]);
    // Never stamped reads as working, not as broken.
    expect(feeds.run).toEqual({ kind: 'ok', provider: 'garmin' });
  });

  it('reads "nothing connected" when the fallback read also errors', async () => {
    const { db } = fakeDb([
      { data: null, error: missingColumn },
      { data: null, error: { code: 'XX000', message: 'boom' } },
    ]);
    const feeds = await loadAthleteFeeds(db, 'a1', NOW);
    expect(feeds.run).toEqual({ kind: 'none' });
    expect(feeds.night).toEqual({ kind: 'none' });
    expect(feeds.canWatch).toBe(false);
  });

  it('does not retry on an error that is not a missing column', async () => {
    const { db, selects } = fakeDb([{ data: null, error: { code: 'XX000', message: 'boom' } }]);
    const feeds = await loadAthleteFeeds(db, 'a1', NOW);
    expect(selects).toHaveLength(1);
    expect(feeds.run).toEqual({ kind: 'none' });
  });

  it('reads "nothing connected" when the query throws', async () => {
    const { db } = fakeDb([new Error('network')]);
    const feeds = await loadAthleteFeeds(db, 'a1', NOW);
    expect(feeds).toEqual({ run: { kind: 'none' }, night: { kind: 'none' }, canWatch: false });
  });

  it('reads "nothing connected" for an athlete row that does not exist', async () => {
    const { db } = fakeDb([{ data: null, error: null }]);
    const feeds = await loadAthleteFeeds(db, 'missing', NOW);
    expect(feeds.run).toEqual({ kind: 'none' });
  });
});
