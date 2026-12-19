import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { saveActivityStream, loadActivityStream, activitiesWithStreams } from '@/lib/garmin/stream-store';
import type { ParsedStream } from '@/lib/garmin/streams';

/** Chainable supabase stub over `activity_streams`. Records every call so a test can
 *  read back the table, payload and filters; the terminal call yields `result`. */
type Result = { data?: unknown; error: { code?: string; message?: string } | null };
const db = (result: Result) => {
  const calls: { method: string; args: unknown[] }[] = [];
  const c: Record<string, unknown> = {};
  const rec = (method: string, ret: () => unknown) => (...args: unknown[]) => {
    calls.push({ method, args });
    return ret();
  };
  for (const m of ['select', 'eq']) c[m] = rec(m, () => c);
  c.upsert = rec('upsert', async () => ({ error: result.error }));
  c.maybeSingle = rec('maybeSingle', async () => result);
  c.in = rec('in', async () => result);
  const from = vi.fn(() => c);
  return { client: { from } as unknown as SupabaseClient, from, calls };
};

const stream = (over: Partial<ParsedStream> = {}): ParsedStream => ({
  series: { t: [0, 1, 2], d: [0, 3, 6] },
  sampleCount: 3,
  intervalSec: 1,
  metrics: ['hr'],
  ...over,
});

let err: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  err = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => err.mockRestore());

describe('saveActivityStream', () => {
  it('writes nothing when there is neither a trace nor laps', async () => {
    const s = db({ error: null });
    expect(await saveActivityStream(s.client, { activityId: 'a1', stream: null })).toBe(false);
    expect(await saveActivityStream(s.client, { activityId: 'a1', stream: null, laps: [] })).toBe(false);
    expect(s.from).not.toHaveBeenCalled();
  });

  it('upserts the full trace on activity_id and maps every column', async () => {
    const s = db({ error: null });
    const ok = await saveActivityStream(s.client, {
      activityId: 'a1',
      garminActivityId: '12345',
      stream: stream({ unitCorrection: 'km->m' }),
      laps: [{ lapIndex: 1 }],
    });
    expect(ok).toBe(true);
    expect(s.from).toHaveBeenCalledWith('activity_streams');
    const up = s.calls.find(c => c.method === 'upsert')!;
    const [payload, opts] = up.args as [Record<string, unknown>, unknown];
    expect(opts).toEqual({ onConflict: 'activity_id' });
    expect(payload).toMatchObject({
      activity_id: 'a1',
      garmin_activity_id: 12345,
      source: 'garmin',
      sample_count: 3,
      interval_sec: 1,
      metrics: ['hr'],
      series: { t: [0, 1, 2], d: [0, 3, 6] },
      laps: [{ lapIndex: 1 }],
      unit_correction: 'km->m',
    });
    expect(Number.isNaN(Date.parse(payload.fetched_at as string))).toBe(false);
  });

  it('a laps-only row keeps series as {} (NOT NULL) and zeroes the trace columns', async () => {
    const s = db({ error: null });
    expect(await saveActivityStream(s.client, { activityId: 'a2', stream: null, laps: [{ x: 1 }], source: 'strava' })).toBe(true);
    const [payload] = s.calls.find(c => c.method === 'upsert')!.args as [Record<string, unknown>];
    expect(payload).toMatchObject({
      source: 'strava',
      garmin_activity_id: null,
      sample_count: 0,
      interval_sec: null,
      metrics: [],
      series: {},
      laps: [{ x: 1 }],
      unit_correction: null,
    });
  });

  it('empty laps with a trace store laps as null', async () => {
    const s = db({ error: null });
    await saveActivityStream(s.client, { activityId: 'a3', garminActivityId: 0, stream: stream(), laps: [] });
    const [payload] = s.calls.find(c => c.method === 'upsert')!.args as [Record<string, unknown>];
    expect(payload.laps).toBeNull();
    // 0 is a real id, not "missing".
    expect(payload.garmin_activity_id).toBe(0);
  });

  it.each([
    [{ code: '42P01', message: 'relation does not exist' }],
    [{ code: 'PGRST205', message: 'not in schema cache' }],
    [{ code: 'PGRST204', message: 'column not found' }],
    [{ code: 'XX000', message: 'relation "activity_streams" does not exist' }],
  ])('a missing table (%j) is silent and reports no row written', async (error) => {
    const s = db({ error });
    expect(await saveActivityStream(s.client, { activityId: 'a1', stream: stream() })).toBe(false);
    expect(err).not.toHaveBeenCalled();
  });

  it('any other write error is logged, never thrown, and reports false', async () => {
    const s = db({ error: { code: '23505', message: 'duplicate key' } });
    await expect(saveActivityStream(s.client, { activityId: 'a1', stream: stream() })).resolves.toBe(false);
    expect(err).toHaveBeenCalledWith('activity_streams write failed:', 'duplicate key');
  });
});

describe('loadActivityStream', () => {
  const row = {
    activity_id: 'a1',
    series: { t: [0, 1, 2], d: [0, 3, 6], hr: [120, 121, 122] },
    sample_count: 3,
    interval_sec: '1.5',
    metrics: ['hr'],
    laps: [{ lapIndex: 1 }],
  };

  it('maps a stored row and filters by activity_id', async () => {
    const s = db({ data: row, error: null });
    expect(await loadActivityStream(s.client, 'a1')).toEqual({
      activityId: 'a1',
      series: row.series,
      sampleCount: 3,
      intervalSec: 1.5,
      metrics: ['hr'],
      laps: [{ lapIndex: 1 }],
    });
    expect(s.from).toHaveBeenCalledWith('activity_streams');
    expect(s.calls.find(c => c.method === 'eq')!.args).toEqual(['activity_id', 'a1']);
  });

  it('falls back on defaults for null columns', async () => {
    const s = db({ data: { ...row, sample_count: null, interval_sec: null, metrics: null, laps: null }, error: null });
    expect(await loadActivityStream(s.client, 'a1')).toMatchObject({
      sampleCount: 3,
      intervalSec: 0,
      metrics: [],
      laps: null,
    });
  });

  it('returns null when there is no row or the read fails', async () => {
    expect(await loadActivityStream(db({ data: null, error: null }).client, 'a1')).toBeNull();
    expect(await loadActivityStream(db({ data: row, error: { code: '42P01' } }).client, 'a1')).toBeNull();
  });

  it.each([
    ['laps-only row ({} series)', {}],
    ['null series', null],
    ['single sample', { t: [0], d: [0] }],
    ['missing distance axis', { t: [0, 1, 2] }],
  ])('returns null for a %s, never a non-trace', async (_label, series) => {
    expect(await loadActivityStream(db({ data: { ...row, series }, error: null }).client, 'a1')).toBeNull();
  });
});

describe('activitiesWithStreams', () => {
  it('skips the query for an empty list', async () => {
    const s = db({ data: [], error: null });
    expect(await activitiesWithStreams(s.client, [])).toEqual(new Set());
    expect(s.from).not.toHaveBeenCalled();
  });

  it('returns the ids that have a row, querying with .in', async () => {
    const s = db({ data: [{ activity_id: 'a1' }, { activity_id: 'a3' }], error: null });
    expect(await activitiesWithStreams(s.client, ['a1', 'a2', 'a3'])).toEqual(new Set(['a1', 'a3']));
    expect(s.calls.find(c => c.method === 'in')!.args).toEqual(['activity_id', ['a1', 'a2', 'a3']]);
  });

  it('an error or null data means "none known", not a throw', async () => {
    expect(await activitiesWithStreams(db({ data: null, error: { code: '42P01' } }).client, ['a1'])).toEqual(new Set());
    expect(await activitiesWithStreams(db({ data: null, error: null }).client, ['a1'])).toEqual(new Set());
  });
});
