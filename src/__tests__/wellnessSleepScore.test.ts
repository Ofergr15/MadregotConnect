import { describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';

/**
 * The sleep score (T94): Garmin's daily-sleep answer already carries it, so the sweep stores
 * it — and keeps storing the rest of the night while migration 405 is not pasted.
 */

const getWellness = vi.fn(async (_date: string) => ({ sleepSeconds: 25000, restingHr: 48, sleepScore: 81 as number | null }));
vi.mock('@/lib/garmin/client', async (orig) => {
  const real = await orig<typeof import('@/lib/garmin/client')>();
  return {
    ...real,
    GarminClient: class { getWellness(date: string) { return getWellness(date); } },
  };
});

const { parseSleepPayload } = await import('@/lib/garmin/client');
const { sweepWellness, upsertWellnessRows, fetchNight, LOOKBACK_DAYS } = await import('@/lib/wellness/sweep');

const TODAY = '2026-12-07';
const BASE = ['athlete_id', 'date', 'sleep_seconds', 'resting_hr', 'fetched_at'];

function db(withScore: boolean) {
  const d = createMemoryDb({
    schema: {
      athletes: ['id', 'garmin_auth', 'is_academy', 'status'],
      athlete_wellness: withScore ? [...BASE, 'sleep_score'] : BASE,
    },
    unique: { athlete_wellness: [['athlete_id', 'date']] },
  });
  const id = uid();
  d.tables.athletes.push({ id, garmin_auth: 'x', is_academy: false, status: 'active' });
  return { d, id };
}

describe('parseSleepPayload', () => {
  const payload = (overall: unknown) => ({
    dailySleepDTO: { sleepTimeSeconds: 26_100.4, sleepScores: overall === undefined ? undefined : { overall } },
    restingHeartRate: 47,
  });

  it('reads the overall score when Garmin sends one', () => {
    expect(parseSleepPayload(payload({ value: 82, qualifierKey: 'GOOD' }))).toEqual({ sleepSeconds: 26100, restingHr: 47, sleepScore: 82, sleepStartLocal: null, sleepEndLocal: null });
  });

  it('null when the score is missing: no sleepScores, no overall, no value, or no payload', () => {
    expect(parseSleepPayload(payload(undefined)).sleepScore).toBeNull();
    expect(parseSleepPayload(payload({ qualifierKey: 'FAIR' })).sleepScore).toBeNull();
    expect(parseSleepPayload(payload(null)).sleepScore).toBeNull();
    expect(parseSleepPayload(null)).toEqual({ sleepSeconds: null, restingHr: null, sleepScore: null, sleepStartLocal: null, sleepEndLocal: null });
    expect(parseSleepPayload({})).toEqual({ sleepSeconds: null, restingHr: null, sleepScore: null, sleepStartLocal: null, sleepEndLocal: null });
  });

  it('0 (a night Garmin could not score) and nonsense are null, never a real score', () => {
    expect(parseSleepPayload(payload({ value: 0 })).sleepScore).toBeNull();
    expect(parseSleepPayload(payload({ value: -3 })).sleepScore).toBeNull();
    expect(parseSleepPayload(payload({ value: 140 })).sleepScore).toBeNull();
    expect(parseSleepPayload(payload({ value: 'abc' })).sleepScore).toBeNull();
    // A string number is still a number.
    expect(parseSleepPayload(payload({ value: '77' })).sleepScore).toBe(77);
  });

  it('the score does not change how sleep and resting HR are read', () => {
    expect(parseSleepPayload({ dailySleepDTO: { sleepTimeSeconds: 0 }, restingHeartRate: 0 })).toEqual({ sleepSeconds: null, restingHr: null, sleepScore: null, sleepStartLocal: null, sleepEndLocal: null });
  });
});

describe('storing the score', () => {
  it('with migration 405: the sweep writes sleep_score next to sleep and RHR', async () => {
    getWellness.mockClear();
    const { d, id } = db(true);
    const r = await sweepWellness(d.client as never, TODAY);
    expect(r.failed).toEqual([]);
    const rows = d.tables.athlete_wellness.filter(x => x.athlete_id === id);
    expect(rows).toHaveLength(LOOKBACK_DAYS);
    expect(rows.every(x => x.sleep_score === 81 && x.sleep_seconds === 25000)).toBe(true);
  });

  it('without migration 405: the rows are stored without the score, and the column is asked about once', async () => {
    getWellness.mockClear();
    const { d, id } = db(false);
    const second = uid();
    d.tables.athletes.push({ id: second, garmin_auth: 'x', is_academy: false, status: 'active' });
    const r = await sweepWellness(d.client as never, TODAY);
    expect(r.failed).toEqual([]);
    expect(r.stored).toBe(2 * LOOKBACK_DAYS);
    for (const a of [id, second]) {
      const rows = d.tables.athlete_wellness.filter(x => x.athlete_id === a);
      expect(rows).toHaveLength(LOOKBACK_DAYS);
      expect(rows.every(x => x.sleep_seconds === 25000 && !('sleep_score' in x))).toBe(true);
    }
    // First athlete: one failed try per missing column (405 score, 470 times) + the retry; the second goes straight to the retry.
    expect(d.log.filter(l => l.table === 'athlete_wellness' && l.op === 'upsert')).toHaveLength(4);
  });

  it('a missing score is stored as null, not dropped', async () => {
    getWellness.mockClear();
    getWellness.mockImplementation(async () => ({ sleepSeconds: 25000, restingHr: 48, sleepScore: null }));
    const { d, id } = db(true);
    await sweepWellness(d.client as never, TODAY);
    const rows = d.tables.athlete_wellness.filter(x => x.athlete_id === id);
    expect(rows.every(x => x.sleep_score === null)).toBe(true);
    getWellness.mockImplementation(async () => ({ sleepSeconds: 25000, restingHr: 48, sleepScore: 81 }));
  });

  it('upsertWellnessRows: any other error is returned, not retried', async () => {
    const calls: unknown[] = [];
    const fake = {
      from: () => ({
        upsert: async (rows: unknown) => { calls.push(rows); return { error: { code: '23503', message: 'fk' } }; },
      }),
    };
    const state: { noScore?: boolean } = {};
    const r = await upsertWellnessRows(fake as never, [
      { athlete_id: 'a', date: TODAY, sleep_seconds: 1, resting_hr: 1, sleep_score: 70, fetched_at: 'now' },
    ], state);
    expect(r.error).toEqual({ code: '23503', message: 'fk' });
    expect(calls).toHaveLength(1);
    expect(state.noScore).toBeUndefined();
  });

  it('upsertWellnessRows: a PostgREST schema-cache miss (PGRST204) on sleep_score also falls back', async () => {
    const calls: Array<Array<Record<string, unknown>>> = [];
    const fake = {
      from: () => ({
        upsert: async (rows: Array<Record<string, unknown>>) => {
          calls.push(rows);
          return calls.length === 1
            ? { error: { code: 'PGRST204', message: "Could not find the 'sleep_score' column of 'athlete_wellness' in the schema cache" } }
            : { error: null };
        },
      }),
    };
    const r = await upsertWellnessRows(fake as never, [
      { athlete_id: 'a', date: TODAY, sleep_seconds: 1, resting_hr: 1, sleep_score: 70, fetched_at: 'now' },
    ]);
    expect(r).toEqual({ error: null, scoreStored: false });
    expect(calls).toHaveLength(2);
    expect('sleep_score' in calls[1][0]).toBe(false);
  });

  it('fetchNight (morning reminder) stores the night before the migration too', async () => {
    const { d, id } = db(false);
    const row = await fetchNight(d.client as never, id, TODAY);
    expect(row).toEqual({ sleep_seconds: 25000, resting_hr: 48 });
    expect(d.tables.athlete_wellness.find(x => x.athlete_id === id && x.date === TODAY)?.sleep_seconds).toBe(25000);
  });
});
