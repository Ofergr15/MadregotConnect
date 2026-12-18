import { describe, it, expect } from 'vitest';
import {
  dedupeSameSourceBatch,
  findCrossSourceDuplicate,
  findStoredMatch,
  matchesStoredActivity,
  preferredRecording,
  type BatchCandidate,
  type StoredTwin,
} from '@/lib/activity-dedup';

/**
 * T-63 (B): edge cases of lib/activity-dedup.ts that activityDedup.test.ts,
 * activity-dedup.test.ts and sameClockTwins.test.ts do not reach: explicit UTC
 * offsets and Israel's DST changes, sub-unit threshold edges, paused runs
 * (moving vs elapsed time), multi-sport, rounded manual entries, tie-breaks, and
 * the order-independence that dedupeSameSourceBatch promises.
 *
 * Every timestamp carries an explicit offset, so nothing depends on the machine's
 * timezone. `it.fails` pins a real bug (see the PR); the module is unchanged.
 */

const T0 = Date.parse('2026-06-01T06:00:00Z');
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

const row = (over: Partial<StoredTwin> = {}): StoredTwin => ({
  id: 'r1',
  source: 'strava',
  start_time: iso(T0),
  distance: 10_000,
  duration: null,
  ...over,
});

const cand = (over: Partial<BatchCandidate> & { activityId: number }): BatchCandidate => ({
  startTimeLocal: iso(T0),
  distance: 10_000,
  duration: 3000,
  ...over,
});

describe('timezones and DST', () => {
  it('compares instants, not wall clocks: +03:00 and Z for the same moment match', () => {
    expect(matchesStoredActivity([row({ start_time: '2026-06-01T06:00:00Z' })], '2026-06-01T09:00:00+03:00', 10_000)).toBe(true);
  });

  it('reads Postgres-style timestamps (microseconds, +00:00)', () => {
    expect(matchesStoredActivity([row({ start_time: '2026-06-01T06:00:00.123456+00:00' })], iso(T0 + 30_000), 10_000)).toBe(true);
  });

  it('Israel fall-back (2026-10-25): the same wall clock an hour apart is two runs', () => {
    // 01:30 IDT (+03:00) and 01:30 IST (+02:00) both exist that night, one hour apart.
    expect(matchesStoredActivity([row({ start_time: '2026-10-25T01:30:00+03:00' })], '2026-10-25T01:30:00+02:00', 10_000)).toBe(false);
  });

  it('Israel spring-forward (2026-03-27): 01:55 +02:00 and 03:05 +03:00 are ten minutes apart, one run', () => {
    expect(matchesStoredActivity([row({ start_time: '2026-03-27T01:55:00+02:00' })], '2026-03-27T03:05:00+03:00', 10_000)).toBe(true);
  });

  it('a run that crosses midnight UTC still matches its twin', () => {
    expect(matchesStoredActivity([row({ start_time: '2026-06-01T23:55:00Z' })], '2026-06-02T00:05:00Z', 10_000)).toBe(true);
  });

  it('builds the query window in UTC from an offset start time', async () => {
    const calls: Array<[string, ...unknown[]]> = [];
    const b: any = {
      select: (...a: unknown[]) => (calls.push(['select', ...a]), b),
      eq: (...a: unknown[]) => (calls.push(['eq', ...a]), b),
      gte: (...a: unknown[]) => (calls.push(['gte', ...a]), b),
      lte: (...a: unknown[]) => (calls.push(['lte', ...a]), Promise.resolve({ data: [], error: null })),
    };
    await findCrossSourceDuplicate({ from: () => b } as any, 'ath', '2026-06-01T09:00:00+03:00', 10_000);
    expect(calls).toContainEqual(['gte', 'start_time', '2026-06-01T05:45:00.000Z']);
    expect(calls).toContainEqual(['lte', 'start_time', '2026-06-01T06:15:00.000Z']);
  });
});

describe('threshold edges, below one unit', () => {
  it('15 minutes and one millisecond is outside the window', () => {
    expect(matchesStoredActivity([row()], iso(T0 + 15 * MIN), 10_000)).toBe(true);
    expect(matchesStoredActivity([row()], iso(T0 + 15 * MIN + 1), 10_000)).toBe(false);
    expect(matchesStoredActivity([row()], iso(T0 - 15 * MIN - 1), 10_000)).toBe(false);
  });

  it('a hair over 10% is outside the distance tolerance', () => {
    expect(matchesStoredActivity([row({ distance: 11_000 })], iso(T0), 10_000)).toBe(true);
    expect(matchesStoredActivity([row({ distance: 11_000.001 })], iso(T0), 10_000)).toBe(false);
  });

  it('the tolerance is relative to the CANDIDATE, so the verdict depends on which row is stored', () => {
    // Current behaviour, pinned: 100 m off 900 m is 11.1%, 100 m off 1000 m is 10%.
    expect(matchesStoredActivity([row({ distance: 1000 })], iso(T0), 900)).toBe(false);
    expect(matchesStoredActivity([row({ distance: 900 })], iso(T0), 1000)).toBe(true);
  });

  it('a tiny sub-metre difference on a very short run still matches', () => {
    expect(matchesStoredActivity([row({ distance: 400.4 })], iso(T0), 400)).toBe(true);
  });

  it('fractional durations work in the overlap test', () => {
    // 2 rep-length recordings, 0.5 s apart in duration: one run.
    expect(matchesStoredActivity([row({ duration: 429.5 })], iso(T0 + 1000), 10_000, 430)).toBe(true);
  });

  // BUG: `distanceMeters <= 0` is false for NaN/undefined, and a NaN ratio is never
  // "> tolerance", so a candidate with no number for distance matches ANY stored run
  // inside the 15-minute window (null and 0 are refused correctly).
  const farOff = () => [row({ distance: 5_000, start_time: iso(T0 + 10 * MIN) })];

  it('null and 0 candidate distances are refused (the guard that NaN slips past)', () => {
    expect(matchesStoredActivity(farOff(), iso(T0), 0)).toBe(false);
    expect(matchesStoredActivity(farOff(), iso(T0), null as unknown as number)).toBe(false);
  });

  it.fails('a candidate with a NaN distance is no distance evidence (BUG)', () => {
    expect(matchesStoredActivity(farOff(), iso(T0), Number.NaN)).toBe(false);
  });

  it.fails('a candidate with an undefined distance is no distance evidence (BUG)', () => {
    expect(matchesStoredActivity(farOff(), iso(T0), undefined as unknown as number)).toBe(false);
  });
});

describe('Garmin vs Strava recordings of one run', () => {
  it('a paused run: Garmin elapsed 60 min vs Strava moving 50 min still matches', () => {
    // sameClock refuses (50/60 = 83% of the longer); the distance rule + 80% of the shorter accepts.
    expect(matchesStoredActivity([row({ distance: 10_050, duration: 3000 })], iso(T0), 10_000, 3600)).toBe(true);
  });

  it('identical start second, Strava distance off by 15%, but Strava has no duration: two rows', () => {
    // Pinned limitation: sameClock needs both durations.
    expect(matchesStoredActivity([row({ distance: 11_500, duration: null })], iso(T0), 10_000, 3000)).toBe(false);
  });

  it('the first matching row wins even when a later one is a closer twin', () => {
    const far = row({ id: 'far', start_time: iso(T0 + 12 * MIN) });
    const near = row({ id: 'near', start_time: iso(T0) });
    expect(findStoredMatch([far, near], iso(T0), 10_000)?.id).toBe('far');
  });
});

describe('multi-sport and manual entries', () => {
  it('a brick (bike then run, back to back) stays two activities', () => {
    const bike = row({ distance: 30_000, duration: 3600 });
    expect(matchesStoredActivity([bike], iso(T0 + 61 * MIN), 6_000, 1800)).toBe(false);
  });

  it('a multisport total and its single leg on the same start are not merged', () => {
    // Garmin multisport 90 min / 36 km vs Strava's 60 min / 30 km bike leg.
    expect(matchesStoredActivity([row({ distance: 36_000, duration: 5400 })], iso(T0), 30_000, 3600)).toBe(false);
  });

  it('the matcher is sport-blind: two recordings on the same clock merge whatever their labels', () => {
    // Pinned: nothing here sees sport_type, so a "walk" and a "run" on one clock are one row.
    expect(matchesStoredActivity([row({ distance: 4_000, duration: 3600 })], iso(T0 + 30_000), 9_000, 3580)).toBe(true);
  });

  it('a time-only manual entry whose start is rounded by more than two minutes is not caught', () => {
    // Pinned limitation: watch 06:03:27, manual 06:00, distance unknown.
    const watch = row({ start_time: iso(T0 + 3 * MIN + 27_000), duration: 3550 });
    expect(matchesStoredActivity([watch], iso(T0), 0, 3600)).toBe(false);
  });

  it('a time-only manual entry rounded to within two minutes is caught', () => {
    const watch = row({ start_time: iso(T0 + 90_000), duration: 3550 });
    expect(matchesStoredActivity([watch], iso(T0), 0, 3600)).toBe(true);
  });
});

describe('preferredRecording tie-breaks', () => {
  it('GPS beats laps and length', () => {
    const gps = cand({ activityId: 9, startLatitude: 32, lapCount: 0, duration: 100 });
    const band = cand({ activityId: 1, lapCount: 12, duration: 5000 });
    expect(preferredRecording(band, gps)).toBe(gps);
  });

  it('null and 0 laps tie, null and 0 durations tie, then the lower id wins', () => {
    const a = cand({ activityId: 7, lapCount: null, duration: null });
    const b = cand({ activityId: 3, lapCount: 0, duration: 0 });
    expect(preferredRecording(a, b)).toBe(b);
    expect(preferredRecording(b, a)).toBe(b);
  });

  it('the same id listed twice keeps the first copy', () => {
    const first = cand({ activityId: 5 });
    const again = cand({ activityId: 5 });
    expect(preferredRecording(first, again)).toBe(first);
    const { keep, dropped } = dedupeSameSourceBatch([first, again]);
    expect(keep).toEqual([first]);
    expect(keep[0]).toBe(first);
    expect(dropped).toEqual([{ kept: first, dropped: again }]);
  });
});

describe('dedupeSameSourceBatch order-independence', () => {
  it('a batch with one candidate is passed through', () => {
    const only = cand({ activityId: 1 });
    expect(dedupeSameSourceBatch([only])).toEqual({ keep: [only], dropped: [] });
  });

  // BUG: the distance tolerance is relative to the candidate (see above), so whether
  // two recordings collapse depends on which one the provider listed first — contrary
  // to the "Order-independent" promise in the module's doc comment.
  it.fails('collapses a 1000 m / 900 m pair the same way in either order (BUG)', () => {
    const a = cand({ activityId: 1, distance: 1000, duration: null });
    const b = cand({ activityId: 2, distance: 900, duration: null, startTimeLocal: iso(T0 + MIN) });
    expect(dedupeSameSourceBatch([a, b]).keep).toHaveLength(dedupeSameSourceBatch([b, a]).keep.length);
  });

  // BUG: a replacement is not re-checked against the rest of `keep`. A (06:00),
  // B (06:10, GPS) and C (06:20), 50 min each: A~B and B~C, A and C too far apart.
  // Listed A, C, B: B replaces A, and the result holds B and C — two twins.
  it.fails('never keeps two rows that are twins of each other (BUG)', () => {
    const A = cand({ activityId: 1, startTimeLocal: iso(T0) });
    const C = cand({ activityId: 3, startTimeLocal: iso(T0 + 20 * MIN) });
    const B = cand({ activityId: 2, startTimeLocal: iso(T0 + 10 * MIN), startLatitude: 32 });
    const { keep } = dedupeSameSourceBatch([A, C, B]);
    for (const k of keep) {
      const others = keep.filter((o) => o !== k).map((o) => ({ start_time: o.startTimeLocal, distance: o.distance, duration: o.duration }));
      expect(findStoredMatch(others, k.startTimeLocal, k.distance, k.duration)).toBeNull();
    }
  });

  it('the same chain listed A, B, C collapses to fewer rows than A, C, B (the bug above, as current behaviour)', () => {
    const A = cand({ activityId: 1, startTimeLocal: iso(T0) });
    const C = cand({ activityId: 3, startTimeLocal: iso(T0 + 20 * MIN) });
    const B = cand({ activityId: 2, startTimeLocal: iso(T0 + 10 * MIN), startLatitude: 32 });
    expect(dedupeSameSourceBatch([A, B, C]).keep).toEqual([B]);
    expect(dedupeSameSourceBatch([A, C, B]).keep).toEqual([B, C]);
  });
});
