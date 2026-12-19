import { describe, it, expect } from 'vitest';
import { findCrossSourceDuplicate, type StoredTwin } from '@/lib/activity-dedup';

/**
 * Time skew and distance tolerance of `findCrossSourceDuplicate`, end to end: the
 * fake client APPLIES the athlete and start_time filters the function asks for, so
 * a query window narrower than the matcher's own rule fails here. The other dedup
 * suites test the in-memory matcher, or a client that returns its rows regardless.
 */

const T0 = Date.parse('2026-06-01T06:00:00Z');
const SEC = 1000;
const MIN = 60 * SEC;
const iso = (ms: number) => new Date(ms).toISOString();

type Row = StoredTwin & { athlete_id: string };

const row = (over: Partial<Row> = {}): Row => ({
  id: 'strava-row',
  athlete_id: 'ath-1',
  source: 'strava',
  start_time: iso(T0),
  distance: 10_000,
  duration: 3000,
  ...over,
});

function dbOf(rows: Row[]) {
  let held = rows;
  const at = (r: Row, col: string) => Date.parse(String(r[col as keyof Row]));
  const query = {
    select: () => query,
    eq: (col: string, v: unknown) => {
      held = held.filter((r) => r[col as keyof Row] === v);
      return query;
    },
    gte: (col: string, v: string) => {
      held = held.filter((r) => at(r, col) >= Date.parse(v));
      return query;
    },
    lte: (col: string, v: string) => {
      held = held.filter((r) => at(r, col) <= Date.parse(v));
      return query;
    },
    then: (resolve: (r: { data: Row[]; error: null }) => unknown) => resolve({ data: held, error: null }),
  };
  return { from: () => query } as unknown as Parameters<typeof findCrossSourceDuplicate>[0];
}

/** The id of the twin found for a run starting at T0 (10 km in 50 min by default), or null. */
const find = async (rows: Row[], duration: number | null = 3000, distance = 10_000) =>
  (await findCrossSourceDuplicate(dbOf(rows), 'ath-1', iso(T0), distance, duration))?.id ?? null;

describe('findCrossSourceDuplicate — time skew', () => {
  // Without durations only the 15-minute window decides, inclusive at both ends.
  it.each([
    ['same second', 0, 'strava-row'],
    ['15 min later', 15 * MIN, 'strava-row'],
    ['15 min earlier', -15 * MIN, 'strava-row'],
    ['15 min + 1 ms later', 15 * MIN + 1, null],
    ['15 min + 1 ms earlier', -15 * MIN - 1, null],
  ])('no durations, twin %s', async (_label, skew, expected) => {
    expect(await find([row({ start_time: iso(T0 + skew), duration: null })], null)).toBe(expected);
  });

  // Two 50-minute recordings 10 minutes apart share exactly 80% of the clock.
  it.each([
    ['10 min later', 10 * MIN, 'strava-row'],
    ['10 min earlier', -10 * MIN, 'strava-row'],
    ['10 min + 1 s later', 10 * MIN + SEC, null],
    ['10 min + 1 s earlier', -10 * MIN - SEC, null],
  ])('with durations the overlap narrows the window: %s', async (_label, skew, expected) => {
    expect(await find([row({ start_time: iso(T0 + skew) })])).toBe(expected);
  });

  it('a rep nine minutes earlier at the same distance is not a duplicate', async () => {
    const rep = row({ start_time: iso(T0 - 9 * MIN), distance: 2000, duration: 430 });
    expect(await find([rep], 430, 2000)).toBeNull();
  });

  it('a whole-hour skew (a timezone mix-up) is not bridged', async () => {
    expect(await find([row({ start_time: iso(T0 + 60 * MIN) })])).toBeNull();
  });
});

describe('findCrossSourceDuplicate — distance tolerance', () => {
  // Three minutes of skew keeps the shared-clock rule (two minutes) out of it.
  const skewed = (distance: number | null) => row({ start_time: iso(T0 + 3 * MIN), distance });

  it.each([
    [9_000, 'strava-row'],
    [11_000, 'strava-row'],
    [8_999, null],
    [11_001, null],
    [0, null],
    [null, null],
  ])('10 km against a stored %s m', async (distance, expected) => {
    expect(await find([skewed(distance)])).toBe(expected);
  });

  it('beyond 10% still matches while the starts are within two minutes, either side', async () => {
    for (const skew of [2 * MIN, -2 * MIN]) {
      expect(await find([row({ start_time: iso(T0 + skew), distance: 11_500 })])).toBe('strava-row');
    }
    for (const skew of [2 * MIN + 1, -2 * MIN - 1]) {
      expect(await find([row({ start_time: iso(T0 + skew), distance: 11_500 })])).toBeNull();
    }
  });

  it('beyond 10% needs both durations, even on the same second', async () => {
    expect(await find([row({ distance: 11_500 })], null)).toBeNull();
    expect(await find([row({ distance: 11_500, duration: null })])).toBeNull();
  });
});

describe('findCrossSourceDuplicate — which row comes back', () => {
  it('passes over rows that fail on skew or distance and returns the real twin', async () => {
    const rows = [
      row({ id: 'too-early', start_time: iso(T0 - 12 * MIN) }),
      row({ id: 'too-short', start_time: iso(T0 + 3 * MIN), distance: 5_000, duration: 1500 }),
      row({ id: 'twin', start_time: iso(T0 + 20 * SEC), distance: 10_040, duration: 2990 }),
    ];
    expect(await find(rows)).toBe('twin');
  });

  it('never matches a teammate who ran the same session on the same clock', async () => {
    expect(await find([row({ athlete_id: 'ath-2' })])).toBeNull();
  });
});
