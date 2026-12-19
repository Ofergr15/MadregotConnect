import { describe, it, expect } from 'vitest';
import {
  dedupeSameSourceBatch,
  findCrossSourceDuplicate,
  findStoredMatch,
  hasCrossSourceDuplicate,
  matchesStoredActivity,
  preferredRecording,
  runsOverlapEnough,
  sameClock,
  twinVerdict,
  upgradePatch,
  type BatchCandidate,
  type StoredTwin,
} from '@/lib/activity-dedup';

/**
 * Focused coverage for every export of `lib/activity-dedup.ts`, synthetic data
 * only. `activityDedup.test.ts` pins the measured production cases; this file
 * covers what that one doesn't reach — `sameClock`, `upgradePatch`, the two
 * query wrappers (against a fake client) — plus boundary cases of the rest.
 *
 * Timestamps carry an explicit `Z` so the result never depends on the machine's
 * timezone.
 */

const T0 = Date.parse('2026-06-01T06:00:00Z');
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe('sameClock', () => {
  it('is true for two recordings of one run starting the same second', () => {
    expect(sameClock(T0, 3000, T0, 3000)).toBe(true);
  });

  it('ignores distance entirely — it only sees the clock', () => {
    // (The function takes no distance; this is the treadmill case at the call site.)
    expect(sameClock(T0, 2900, T0 + 30_000, 3000)).toBe(true);
  });

  it('allows a start gap up to two minutes, and no more', () => {
    expect(sameClock(T0, 3600, T0 + 2 * MIN, 3600)).toBe(true);
    expect(sameClock(T0, 3600, T0 + 2 * MIN + 1, 3600)).toBe(false);
  });

  it('measures overlap against the LONGER recording (85%)', () => {
    // Same start, 85 s of 100 s shared → exactly the threshold.
    expect(sameClock(T0, 100, T0, 85)).toBe(true);
    expect(sameClock(T0, 100, T0, 84)).toBe(false);
  });

  it('is symmetric', () => {
    const cases: Array<[number, number, number, number]> = [
      [T0, 3000, T0 + 60_000, 2950],
      [T0, 100, T0, 84],
      [T0, 600, T0 + 2 * MIN + 1, 600],
    ];
    for (const [a, ad, b, bd] of cases) {
      expect(sameClock(a, ad, b, bd)).toBe(sameClock(b, bd, a, ad));
    }
  });

  it('needs both durations, and positive ones', () => {
    expect(sameClock(T0, null, T0, 3000)).toBe(false);
    expect(sameClock(T0, 3000, T0, undefined)).toBe(false);
    expect(sameClock(T0, 0, T0, 3000)).toBe(false);
    expect(sameClock(T0, -10, T0, 3000)).toBe(false);
  });
});

describe('runsOverlapEnough — boundaries', () => {
  it('measures overlap against the SHORTER recording (80%)', () => {
    // A 100 s recording fully inside a 1000 s one shares 100% of the shorter.
    expect(runsOverlapEnough(T0, 1000, T0 + 100_000, 100)).toBe(true);
    // 80 of 100 s shared → exactly the threshold; 79 → not.
    expect(runsOverlapEnough(T0, 100, T0 + 20_000, 100)).toBe(true);
    expect(runsOverlapEnough(T0, 100, T0 + 21_000, 100)).toBe(false);
  });

  it('treats a zero or negative duration as unknown (answers yes)', () => {
    expect(runsOverlapEnough(T0, 0, T0 + 10 * MIN, 600)).toBe(true);
    expect(runsOverlapEnough(T0, 600, T0 + 10 * MIN, -1)).toBe(true);
  });

  it('is false when the second recording starts after the first ended', () => {
    expect(runsOverlapEnough(T0, 600, T0 + 11 * MIN, 600)).toBe(false);
  });
});

describe('findStoredMatch / matchesStoredActivity — edge cases', () => {
  const row = (over: Partial<StoredTwin> = {}): StoredTwin => ({
    id: 'r1',
    source: 'strava',
    start_time: iso(T0),
    distance: 10_000,
    duration: 3000,
    ...over,
  });

  it('matches across a large distance disagreement when the clock is shared', () => {
    // Treadmill: Garmin corrected to 8 km, Strava kept 9.24 km — same second, same length.
    const r = row({ distance: 9238 });
    expect(findStoredMatch([r], iso(T0), 8000, 3000)).toBe(r);
  });

  it('matches a time-only manual entry (no distance) on the shared clock alone', () => {
    const r = row({ distance: null });
    expect(findStoredMatch([r], iso(T0), 0, 3000)).toBe(r);
    // ...but not without a duration to prove it.
    expect(findStoredMatch([r], iso(T0), 0, null)).toBeNull();
  });

  it('returns the FIRST matching row when several qualify', () => {
    const a = row({ id: 'a' });
    const b = row({ id: 'b' });
    expect(findStoredMatch([a, b], iso(T0), 10_000, 3000)?.id).toBe('a');
  });

  it('skips rows with a null start_time', () => {
    expect(findStoredMatch([row({ start_time: null })], iso(T0), 10_000, 3000)).toBeNull();
  });

  it('returns null for an unparseable candidate start', () => {
    expect(findStoredMatch([row()], 'not a date', 10_000, 3000)).toBeNull();
    expect(matchesStoredActivity([row()], 'not a date', 10_000, 3000)).toBe(false);
  });

  it('accepts exactly 10% distance difference (relative to the candidate)', () => {
    const noDur = row({ duration: null });
    expect(matchesStoredActivity([noDur], iso(T0), 10_000)).toBe(true);
    expect(matchesStoredActivity([row({ duration: null, distance: 11_000 })], iso(T0), 10_000)).toBe(true);
    expect(matchesStoredActivity([row({ duration: null, distance: 11_001 })], iso(T0), 10_000)).toBe(false);
  });

  it('accepts exactly 15 minutes start gap without durations', () => {
    const r = row({ duration: null, start_time: iso(T0 + 15 * MIN) });
    expect(matchesStoredActivity([r], iso(T0), 10_000)).toBe(true);
    const late = row({ duration: null, start_time: iso(T0 + 15 * MIN + 1000) });
    expect(matchesStoredActivity([late], iso(T0), 10_000)).toBe(false);
  });
});

describe('twinVerdict', () => {
  const twin = (source: string | null): StoredTwin => ({
    id: 'x',
    source,
    start_time: iso(T0),
    distance: 1,
  });

  it('insert / upgrade / skip', () => {
    expect(twinVerdict(null)).toBe('insert');
    expect(twinVerdict(twin('strava'))).toBe('upgrade');
    expect(twinVerdict(twin('garmin'))).toBe('skip');
    expect(twinVerdict(twin(null))).toBe('skip');
  });

  it('is case-sensitive on the source tag (only the exact stored value upgrades)', () => {
    expect(twinVerdict(twin('Strava'))).toBe('skip');
  });
});

describe('upgradePatch', () => {
  const garminRow = () => ({
    athlete_id: 'ath-1',
    garmin_activity_id: 123,
    activity_name: 'Morning Run',
    shoe_id: 'shoe-now',
    start_time: iso(T0),
    distance: 10_000,
    duration: 3000,
    calories: null,
    average_hr: undefined,
    laps: [{ distance: 1000 }],
    gps_points: [[32.1, 34.8]],
    has_polyline: true,
  });

  it('keeps reported fields and stamps source = garmin', () => {
    const p = upgradePatch(garminRow());
    expect(p).toMatchObject({
      garmin_activity_id: 123,
      start_time: iso(T0),
      distance: 10_000,
      duration: 3000,
      laps: [{ distance: 1000 }],
      gps_points: [[32.1, 34.8]],
      has_polyline: true,
      source: 'garmin',
    });
  });

  it('never writes athlete_id, activity_name or shoe_id', () => {
    const p = upgradePatch(garminRow());
    expect(p).not.toHaveProperty('athlete_id');
    expect(p).not.toHaveProperty('activity_name');
    expect(p).not.toHaveProperty('shoe_id');
  });

  it('drops null and undefined values rather than erasing Strava’s copy', () => {
    const p = upgradePatch(garminRow());
    expect(p).not.toHaveProperty('calories');
    expect(p).not.toHaveProperty('average_hr');
  });

  it('keeps falsy-but-real values (0, false, empty string)', () => {
    const p = upgradePatch({ elevation_gain: 0, is_manual: false, description: '' });
    expect(p).toEqual({ elevation_gain: 0, is_manual: false, description: '', source: 'garmin' });
  });

  it('drops an empty gps_points array and the has_polyline that travels with it', () => {
    const p = upgradePatch({ ...garminRow(), gps_points: [], has_polyline: false });
    expect(p).not.toHaveProperty('gps_points');
    expect(p).not.toHaveProperty('has_polyline');
  });

  it('drops has_polyline when gps_points is absent altogether', () => {
    const p = upgradePatch({ distance: 5000, has_polyline: true });
    expect(p).toEqual({ distance: 5000, source: 'garmin' });
  });

  it('overrides a source already present on the row', () => {
    expect(upgradePatch({ source: 'strava' }).source).toBe('garmin');
  });

  it('does not mutate its input', () => {
    const row = garminRow();
    const snapshot = JSON.parse(JSON.stringify(row));
    upgradePatch(row);
    expect(JSON.parse(JSON.stringify(row))).toEqual(snapshot);
  });

  it('handles an empty row', () => {
    expect(upgradePatch({})).toEqual({ source: 'garmin' });
  });
});

/**
 * The rules above, seen from the row they protect: an upgrade is an UPDATE, so what
 * matters is what the Strava row holds once the patch has landed on it.
 */
describe('upgradePatch — the Strava row after the upgrade', () => {
  const stravaRow = {
    id: 'row-strava',
    athlete_id: 'ath-1',
    source: 'strava',
    strava_activity_id: 987654,
    garmin_activity_id: -987654,
    activity_name: 'My own title',
    shoe_id: 'shoe-then',
    start_time: iso(T0),
    distance: 10_020,
    duration: 3010,
    calories: 640,
    laps: [{ distance: 1000 }],
    gps_points: [[32.0, 34.7]],
    has_polyline: true,
  };
  const garminRow = {
    athlete_id: 'ath-1',
    garmin_activity_id: 123,
    activity_name: 'Tel Aviv Running',
    shoe_id: 'shoe-now',
    start_time: iso(T0),
    distance: 10_000,
    duration: 3000,
    calories: null,
    laps: [{ distance: 2000, wktStepIndex: 0 }],
    gps_points: [] as number[][],
    has_polyline: false,
  };
  const upgrade = (row: Record<string, unknown>) => {
    expect(twinVerdict(stravaRow)).toBe('upgrade');
    return { ...stravaRow, ...upgradePatch(row) };
  };

  it('takes Garmin’s evidence and keeps everything else Strava or the athlete set', () => {
    expect(upgrade(garminRow)).toEqual({
      ...stravaRow,
      source: 'garmin',
      garmin_activity_id: 123,
      distance: 10_000,
      duration: 3000,
      laps: [{ distance: 2000, wktStepIndex: 0 }],
    });
  });

  it('keeps strava_activity_id, whether the Garmin row omits it or carries a null', () => {
    // It is how the Strava sync recognises the run; losing it inserts a second copy.
    for (const row of [garminRow, { ...garminRow, strava_activity_id: null }]) {
      expect(upgradePatch(row)).not.toHaveProperty('strava_activity_id');
      expect(upgrade(row).strava_activity_id).toBe(987654);
    }
  });

  it('leaves the name and shoe alone even when the stored ones are empty', () => {
    const bare = { ...stravaRow, activity_name: null, shoe_id: null };
    expect({ ...bare, ...upgradePatch(garminRow) }).toMatchObject({ activity_name: null, shoe_id: null });
  });

  it('is settled afterwards: the upgraded row is skipped by the next sync', () => {
    expect(twinVerdict(upgrade(garminRow))).toBe('skip');
  });
});

/**
 * A minimal stand-in for the Supabase query builder, recording the filters the
 * wrapper applied and resolving with the given rows.
 */
function fakeClient(rows: StoredTwin[] | null) {
  const calls: Array<[string, ...unknown[]]> = [];
  const builder: any = {
    select: (...a: unknown[]) => (calls.push(['select', ...a]), builder),
    eq: (...a: unknown[]) => (calls.push(['eq', ...a]), builder),
    gte: (...a: unknown[]) => (calls.push(['gte', ...a]), builder),
    lte: (...a: unknown[]) => (calls.push(['lte', ...a]), Promise.resolve({ data: rows, error: null })),
  };
  const client: any = {
    from: (table: string) => (calls.push(['from', table]), builder),
  };
  return { client, calls };
}

describe('findCrossSourceDuplicate / hasCrossSourceDuplicate', () => {
  const twin: StoredTwin = {
    id: 'strava-row',
    source: 'strava',
    start_time: iso(T0 + 20_000),
    distance: 10_050,
    duration: 3010,
  };

  it('queries this athlete’s rows inside ±15 minutes and returns the twin', async () => {
    const { client, calls } = fakeClient([twin]);
    const found = await findCrossSourceDuplicate(client, 'ath-1', iso(T0), 10_000, 3000);
    expect(found).toBe(twin);
    expect(calls).toContainEqual(['from', 'athlete_activities']);
    expect(calls).toContainEqual(['eq', 'athlete_id', 'ath-1']);
    expect(calls).toContainEqual(['gte', 'start_time', iso(T0 - 15 * MIN)]);
    expect(calls).toContainEqual(['lte', 'start_time', iso(T0 + 15 * MIN)]);
    const select = calls.find((c) => c[0] === 'select');
    expect(String(select?.[1])).toContain('duration');
  });

  it('returns null when the window holds nothing matching', async () => {
    const { client } = fakeClient([{ ...twin, distance: 5000, duration: 1500 }]);
    expect(await findCrossSourceDuplicate(client, 'ath-1', iso(T0), 10_000, 3000)).toBeNull();
  });

  it('treats a null data response as no rows', async () => {
    const { client } = fakeClient(null);
    expect(await findCrossSourceDuplicate(client, 'ath-1', iso(T0), 10_000)).toBeNull();
    expect(await hasCrossSourceDuplicate(client, 'ath-1', iso(T0), 10_000)).toBe(false);
  });

  it('returns null without querying for an unparseable start time', async () => {
    const { client, calls } = fakeClient([twin]);
    expect(await findCrossSourceDuplicate(client, 'ath-1', 'garbage', 10_000)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('hasCrossSourceDuplicate is the boolean of the same lookup', async () => {
    expect(await hasCrossSourceDuplicate(fakeClient([twin]).client, 'ath-1', iso(T0), 10_000, 3000)).toBe(true);
    expect(await hasCrossSourceDuplicate(fakeClient([]).client, 'ath-1', iso(T0), 10_000, 3000)).toBe(false);
  });
});

describe('preferredRecording / dedupeSameSourceBatch — edge cases', () => {
  const cand = (over: Partial<BatchCandidate> & { activityId: number }): BatchCandidate => ({
    startTimeLocal: iso(T0),
    distance: 10_000,
    duration: 3000,
    ...over,
  });

  it('treats startLatitude 0 as a GPS fix (equator is a real place)', () => {
    const fix = cand({ activityId: 2, startLatitude: 0 });
    const none = cand({ activityId: 1, startLatitude: null });
    expect(preferredRecording(none, fix)).toBe(fix);
  });

  it('is order-independent for a pair', () => {
    const a = cand({ activityId: 5, lapCount: 3 });
    const b = cand({ activityId: 4, lapCount: 1 });
    expect(preferredRecording(a, b)).toBe(preferredRecording(b, a));
    const c = cand({ activityId: 9 });
    const d = cand({ activityId: 8 });
    expect(preferredRecording(c, d)).toBe(d);
    expect(preferredRecording(d, c)).toBe(d);
  });

  it('collapses three recordings of one run to the best one', () => {
    const band = cand({ activityId: 1, distance: 9_800 });
    const watch = cand({ activityId: 2, startLatitude: 32.1, lapCount: 10 });
    const phone = cand({ activityId: 3, startLatitude: 32.1, lapCount: 0 });
    for (const order of [
      [band, watch, phone],
      [phone, band, watch],
      [watch, phone, band],
    ]) {
      const { keep, dropped } = dedupeSameSourceBatch(order);
      expect(keep).toEqual([watch]);
      expect(dropped).toHaveLength(2);
      expect(dropped.every((d) => d.dropped !== watch)).toBe(true);
    }
  });

  it('keeps the replacement at the original position in `keep`', () => {
    const before = cand({ activityId: 10, startTimeLocal: iso(T0 - 3 * 3600_000) });
    const weak = cand({ activityId: 11 });
    const after = cand({ activityId: 12, startTimeLocal: iso(T0 + 3 * 3600_000) });
    const strong = cand({ activityId: 13, startLatitude: 32 });
    const { keep, dropped } = dedupeSameSourceBatch([before, weak, after, strong]);
    expect(keep).toEqual([before, strong, after]);
    expect(dropped).toEqual([{ kept: strong, dropped: weak }]);
  });

  it('does not mutate the input list', () => {
    const list = [cand({ activityId: 1 }), cand({ activityId: 2, startLatitude: 1 })];
    const copy = [...list];
    dedupeSameSourceBatch(list);
    expect(list).toEqual(copy);
  });
});
