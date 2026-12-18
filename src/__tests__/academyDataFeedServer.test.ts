import { describe, expect, it } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { loadAthleteFeeds } from '@/lib/academy/data-feed-server';

/**
 * lib/academy/data-feed-server — one athlete's provider columns, read and decided by
 * data-feed.ts. What only the read can get wrong: falling back to the pre-101 columns, and
 * reading every failure (an error, a throw, no row) as "nothing connected", never a crash.
 */

const NOW = Date.parse('2026-10-13T06:00:00Z');
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();

const FULL = ['id', 'garmin_auth', 'strava_auth', 'garmin_last_sync_at', 'garmin_auth_failed_at', 'strava_last_sync_at', 'strava_auth_failed_at'];
const PRE_101 = ['id', 'garmin_auth', 'strava_auth'];

function dbWith(columns: string[], row: Record<string, unknown> | null) {
  const db = createMemoryDb({ schema: { athletes: columns } });
  const id = uid();
  if (row) db.tables.athletes.push({ id, ...row });
  return { db, id };
}

describe('loadAthleteFeeds', () => {
  it('a fresh Garmin: runs and nights ok, the watch can be reached', async () => {
    const { db, id } = dbWith(FULL, { garmin_auth: 'blob', strava_auth: null, garmin_last_sync_at: daysAgo(1) });
    expect(await loadAthleteFeeds(db.client, id, NOW)).toEqual({
      run: { kind: 'ok', provider: 'garmin' },
      night: { kind: 'ok', provider: 'garmin' },
      canWatch: true,
    });
    // One read: the full column list answered.
    expect(db.log).toHaveLength(1);
  });

  it('Garmin stale at exactly 3 days, not at 2', async () => {
    const two = dbWith(FULL, { garmin_auth: 'blob', garmin_last_sync_at: daysAgo(2) });
    expect((await loadAthleteFeeds(two.db.client, two.id, NOW)).run).toEqual({ kind: 'ok', provider: 'garmin' });
    const three = dbWith(FULL, { garmin_auth: 'blob', garmin_last_sync_at: daysAgo(3) });
    const feeds = await loadAthleteFeeds(three.db.client, three.id, NOW);
    expect(feeds.run).toEqual({ kind: 'stale', provider: 'garmin', days: 3 });
    expect(feeds.night).toEqual({ kind: 'stale', provider: 'garmin', days: 3 });
    // Stale is not refused: a workout can still be pushed.
    expect(feeds.canWatch).toBe(true);
  });

  it('a refused Garmin is failed and cannot take a workout', async () => {
    const { db, id } = dbWith(FULL, { garmin_auth: 'blob', garmin_last_sync_at: daysAgo(5), garmin_auth_failed_at: daysAgo(4) });
    const feeds = await loadAthleteFeeds(db.client, id, NOW);
    expect(feeds.run.kind).toBe('failed');
    expect(feeds.canWatch).toBe(false);
  });

  it('Strava only: runs ok, no nights, no watch', async () => {
    const { db, id } = dbWith(FULL, { garmin_auth: null, strava_auth: 'blob', strava_last_sync_at: daysAgo(13) });
    expect(await loadAthleteFeeds(db.client, id, NOW)).toEqual({
      run: { kind: 'ok', provider: 'strava' },
      night: { kind: 'none' },
      canWatch: false,
    });
  });

  it('before migration 101 it retries with the credential columns only, and never-stamped reads as ok', async () => {
    const { db, id } = dbWith(PRE_101, { garmin_auth: 'blob', strava_auth: null });
    const feeds = await loadAthleteFeeds(db.client, id, NOW);
    expect(feeds).toEqual({ run: { kind: 'ok', provider: 'garmin' }, night: { kind: 'ok', provider: 'garmin' }, canWatch: true });
    expect(db.log).toHaveLength(2);
  });

  it('a fallback that also fails reads as nothing connected', async () => {
    const { db, id } = dbWith(['id'], { });
    expect(await loadAthleteFeeds(db.client, id, NOW)).toEqual({ run: { kind: 'none' }, night: { kind: 'none' }, canWatch: false });
  });

  it('an unknown athlete reads as nothing connected', async () => {
    const { db } = dbWith(FULL, null);
    expect(await loadAthleteFeeds(db.client, uid(), NOW)).toEqual({ run: { kind: 'none' }, night: { kind: 'none' }, canWatch: false });
  });

  it('an error that is not a missing column: no fallback, nothing connected', async () => {
    const calls: string[] = [];
    const chain = (cols: string) => ({
      eq: () => ({ maybeSingle: async () => { calls.push(cols); return { data: { garmin_auth: true }, error: { code: '57014', message: 'timeout' } }; } }),
    });
    const db = { from: () => ({ select: chain }) };
    expect(await loadAthleteFeeds(db as never, 'x', NOW)).toEqual({ run: { kind: 'none' }, night: { kind: 'none' }, canWatch: false });
    expect(calls).toHaveLength(1);
  });

  it('a thrown read reads as nothing connected', async () => {
    const db = { from: () => { throw new Error('network'); } };
    expect(await loadAthleteFeeds(db as never, 'x', NOW)).toEqual({ run: { kind: 'none' }, night: { kind: 'none' }, canWatch: false });
  });
});
