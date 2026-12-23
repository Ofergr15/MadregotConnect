import { describe, it, expect, vi, beforeEach } from 'vitest';

const getActivityTrace = vi.fn();
const getActivitySplits = vi.fn();
const getActivityWorkout = vi.fn();
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    getActivityTrace = getActivityTrace;
    getActivitySplits = getActivitySplits;
    getActivityWorkout = getActivityWorkout;
  },
}));
const activitiesWithStreams = vi.fn();
const saveActivityStream = vi.fn();
vi.mock('@/lib/garmin/stream-store', () => ({
  activitiesWithStreams: (...a: unknown[]) => activitiesWithStreams(...a),
  saveActivityStream: (...a: unknown[]) => saveActivityStream(...a),
}));

import { backfillActivityStreams } from '@/lib/garmin/stream-backfill';

type Call = { op: string; args: unknown[] };

/** A chainable, thenable query stub that records every call and resolves to `result`. */
function chain(result: unknown, calls: Call[]) {
  const q: Record<string, unknown> = {};
  for (const op of ['select', 'gt', 'lt', 'gte', 'eq', 'in', 'not', 'or', 'order', 'limit', 'update']) {
    q[op] = (...args: unknown[]) => { calls.push({ op, args }); return q; };
  }
  q.then = (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
  return q;
}

function makeDb(opts: { probeError?: boolean; rows?: unknown[]; athletes?: unknown[] }) {
  const calls: Call[] = [];
  const db = {
    from: (table: string) => {
      calls.push({ op: 'from', args: [table] });
      if (table === 'activity_streams') return chain({ data: [], error: opts.probeError ? { message: 'no table' } : null }, calls);
      if (table === 'athlete_activities') return chain({ data: opts.rows ?? [], error: null }, calls);
      return chain({ data: opts.athletes ?? [], error: null }, calls);
    },
  };
  return { db: db as never, calls };
}

const row = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `act-${n}`, athlete_id: 'ath-1', garmin_activity_id: 1000 + n,
  start_time: `2026-12-0${n}T06:00:00Z`, distance: 10000, lap_count: 1, laps: null, ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  activitiesWithStreams.mockResolvedValue(new Set<string>());
  saveActivityStream.mockResolvedValue(true);
  getActivityTrace.mockResolvedValue({ stream: { t: [0, 1] } });
  getActivitySplits.mockResolvedValue([]);
  getActivityWorkout.mockResolvedValue(null);
});

describe('backfillActivityStreams', () => {
  it('stops before any Garmin request when the streams table is missing', async () => {
    const { db } = makeDb({ probeError: true, rows: [row(1)] });
    const r = await backfillActivityStreams(db);
    expect(r.unmigrated).toBe(true);
    expect(r.scanned).toBe(0);
    expect(getActivityTrace).not.toHaveBeenCalled();
  });

  it('returns an empty result with no cursor when there are no rows', async () => {
    const { db } = makeDb({ rows: [] });
    const r = await backfillActivityStreams(db);
    expect(r).toMatchObject({ scanned: 0, streamsAdded: 0, nextBefore: null });
  });

  it('clamps the batch size to 1..60 and defaults to 25', async () => {
    const limits: number[] = [];
    for (const limit of [undefined, 0, 500, -3]) {
      const { db, calls } = makeDb({ rows: [] });
      await backfillActivityStreams(db, limit === undefined ? {} : { limit });
      limits.push(calls.filter(c => c.op === 'limit').map(c => c.args[0] as number).pop()!);
    }
    // 0 is falsy, so it falls back to the default; negatives clamp up to 1.
    expect(limits).toEqual([25, 25, 60, 1]);
  });

  it('applies the cursor, window and athlete filters', async () => {
    const { db, calls } = makeDb({ rows: [] });
    await backfillActivityStreams(db, { before: '2026-12-05', since: '2026-12-01', athleteId: 'ath-9' });
    expect(calls).toContainEqual({ op: 'lt', args: ['start_time', '2026-12-05'] });
    expect(calls).toContainEqual({ op: 'gte', args: ['start_time', '2026-12-01'] });
    expect(calls).toContainEqual({ op: 'eq', args: ['athlete_id', 'ath-9'] });
    // Strava-sourced rows carry a negated id and must never be sent to Garmin.
    expect(calls).toContainEqual({ op: 'gt', args: ['garmin_activity_id', 0] });
  });

  it('skips rows that already have a trace and rows whose athlete has no Garmin auth', async () => {
    activitiesWithStreams.mockResolvedValue(new Set(['act-1']));
    const { db } = makeDb({ rows: [row(2), row(1), row(3, { athlete_id: 'ath-nobody' })], athletes: [{ id: 'ath-1', garmin_auth: 'enc' }] });
    const r = await backfillActivityStreams(db);
    expect(r.scanned).toBe(3);
    expect(r.skipped).toBe(2);
    expect(r.streamsAdded).toBe(1);
    expect(getActivityTrace).toHaveBeenCalledTimes(1);
  });

  it('reports the oldest start_time seen as the next cursor', async () => {
    const { db } = makeDb({ rows: [row(3), row(2), row(1)], athletes: [{ id: 'ath-1', garmin_auth: 'enc' }] });
    const r = await backfillActivityStreams(db);
    expect(r.nextBefore).toBe(row(1).start_time);
  });

  it('with refetch, does not even look up which rows already have a trace', async () => {
    const { db } = makeDb({ rows: [row(1)], athletes: [{ id: 'ath-1', garmin_auth: 'enc' }] });
    await backfillActivityStreams(db, { refetch: true });
    expect(activitiesWithStreams).not.toHaveBeenCalled();
    expect(getActivityTrace).toHaveBeenCalledTimes(1);
  });

  it('only asks for splits when the watch marked laps and none are stored', async () => {
    const auth = [{ id: 'ath-1', garmin_auth: 'enc' }];
    // one lap marked → no request
    await backfillActivityStreams(makeDb({ rows: [row(1, { lap_count: 1 })], athletes: auth }).db);
    expect(getActivitySplits).not.toHaveBeenCalled();
    // unknown lap count → asks
    await backfillActivityStreams(makeDb({ rows: [row(2, { lap_count: null })], athletes: auth }).db);
    expect(getActivitySplits).toHaveBeenCalledTimes(1);
    // laps already stored → no new request
    getActivitySplits.mockClear();
    await backfillActivityStreams(makeDb({ rows: [row(3, { lap_count: 5, laps: [{}, {}] })], athletes: auth }).db);
    expect(getActivitySplits).not.toHaveBeenCalled();
  });

  it('records a per-row error and carries on with the next row', async () => {
    getActivityTrace.mockRejectedValueOnce(new Error('garmin 429')).mockResolvedValueOnce({ stream: {} });
    const { db } = makeDb({ rows: [row(2), row(1)], athletes: [{ id: 'ath-1', garmin_auth: 'enc' }] });
    const r = await backfillActivityStreams(db);
    expect(r.errors).toEqual([{ activityId: 'act-2', error: 'garmin 429' }]);
    expect(r.streamsAdded).toBe(1);
  });

  it('does not count a stream that failed to save', async () => {
    saveActivityStream.mockResolvedValue(false);
    const { db } = makeDb({ rows: [row(1)], athletes: [{ id: 'ath-1', garmin_auth: 'enc' }] });
    const r = await backfillActivityStreams(db);
    expect(r.streamsAdded).toBe(0);
    expect(r.errors).toEqual([]);
  });
});
