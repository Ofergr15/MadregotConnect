import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { createServerClient } from '@/lib/supabase/server';
import { loadAnnualStory } from '@/lib/birthday-year/server';
import { COACH_ID } from '@/lib/constants';
import { readAllPrExclusions, readPrExclusions } from '@/lib/prs/exclusions-store';

/** Runs a runner took out of their records. Not read is not "none": the run would be their record again. */
type Err = { code: string; message: string } | null;
const RUN = { id: 'run5', athlete_id: 'me', activity_name: 'Run', activity_type: 'running', start_time: '2026-06-01T06:00:00+00:00', distance: 5000, duration: 1200, elevation_gain: 0, calories: 0 };
const TABLES: Record<string, Record<string, unknown>[]> = {
  athletes: [{ id: 'me', name: 'Dana', avatar_url: null, gender: null, coach_id: COACH_ID }],
  athlete_activities: [RUN],
  athlete_pr_exclusions: [{ athlete_id: 'me', activity_id: 'gone', bucket_key: '*' }],
};
/** Every call returns the chain; only the exclusions table answers `error`. */
const db = (error: Err) => ({
  from: (table: string) => {
    const bad = table === 'athlete_pr_exclusions' ? error : null;
    const rows = TABLES[table] ?? [];
    const answer = (data: unknown) => ({ data: bad ? null : data, error: bad });
    const q: unknown = new Proxy({}, {
      get: (_t, k) => {
        if (k === 'then') return (ok: (v: unknown) => unknown) => Promise.resolve(answer(rows)).then(ok);
        if (k === 'maybeSingle') return async () => answer(rows[0] ?? null);
        return () => q;
      },
    });
    return q;
  },
}) as unknown as ReturnType<typeof createServerClient>;
const DOWN = { code: '57014', message: 'timeout' };

describe('the runs taken out', () => {
  it('a failed read is an error, for one runner and for the club board', async () => {
    await expect(readPrExclusions(db(DOWN), 'me')).rejects.toThrow('timeout');
    await expect(readAllPrExclusions(db(DOWN))).rejects.toThrow('timeout');
  });
  it.each(['42P01', 'PGRST205'])('no table yet (%s): none', async (code) => {
    expect((await readPrExclusions(db({ code, message: 'no table' }), 'me')).size).toBe(0);
    expect((await readAllPrExclusions(db({ code, message: 'no table' }))).size).toBe(0);
  });
});

describe('the year story', () => {
  beforeEach(() => vi.resetModules()); // the year's numbers are kept per runner
  it('read: with its bests', async () => {
    const story = await loadAnnualStory(db(null) as never, 'me', 2026, '2027-01-02');
    expect(story?.stats.bests.map((b) => b.activityId)).toContain('run5');
  });
  it('not read: goes out without them', async () => {
    const fresh = await import('@/lib/birthday-year/server');
    const story = await fresh.loadAnnualStory(db(DOWN) as never, 'me', 2026, '2027-01-02');
    expect(story?.stats.runs).toBe(1);
    expect(story?.stats.bests).toEqual([]);
  });
});
