import { describe, expect, it } from 'vitest';
import {
  appleUpgradePatch,
  buildAppleActivityRow,
  buildAppleStream,
  enrichmentPatch,
  localWallClock,
  syntheticGarminActivityId,
  validateAppleUpload,
  type AppleActivityUploadV1,
} from '../activity-ingest';

const UUID = '11111111-2222-3333-4444-555555555555';
const START = '2026-01-10T06:00:00Z';
const END = '2026-01-10T06:30:00Z';

const body = (over: Record<string, unknown> = {}) => ({
  appleWorkoutUuid: UUID.toUpperCase(),
  startDate: START,
  endDate: END,
  distanceM: 5000,
  durationS: 1500,
  ...over,
});

function upload(over: Partial<AppleActivityUploadV1> = {}): AppleActivityUploadV1 {
  const res = validateAppleUpload(body());
  if (!res.ok) throw new Error(res.error);
  return { ...res.upload, ...over };
}

describe('validateAppleUpload', () => {
  it('accepts a minimal upload and normalises it', () => {
    const res = validateAppleUpload(body({ name: '  Easy  ', indoor: true }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.upload.appleWorkoutUuid).toBe(UUID);
    expect(res.upload.name).toBe('Easy');
    expect(res.upload.indoor).toBe(true);
    expect(res.upload.timeZone).toBe('Asia/Jerusalem');
    expect(res.upload.laps).toEqual([]);
  });

  it.each([
    [{ schema: 'other' }, 'unknown schema'],
    [{ version: 2 }, 'unsupported version'],
    [{ appleWorkoutUuid: 'nope' }, 'appleWorkoutUuid must be a UUID'],
    [{ workoutPlanId: 'nope' }, 'workoutPlanId must be a UUID'],
    [{ endDate: START }, 'startDate/endDate invalid'],
    [{ startDate: 'garbage' }, 'startDate/endDate invalid'],
    [{ endDate: '2026-01-13T06:30:00Z' }, 'workout longer than 48h'],
    [{ distanceM: -1 }, 'distanceM invalid'],
    [{ distanceM: 400_001 }, 'distanceM invalid'],
    [{ durationS: 0 }, 'durationS invalid'],
  ])('rejects %j', (over, error) => {
    expect(validateAppleUpload(body(over))).toEqual({ ok: false, error });
  });

  it('rejects a workout in the future', () => {
    const s = new Date(Date.now() + 3600_000).toISOString();
    const e = new Date(Date.now() + 7200_000).toISOString();
    expect(validateAppleUpload(body({ startDate: s, endDate: e }))).toEqual({ ok: false, error: 'workout in the future' });
  });

  it('falls back to Jerusalem for an unknown time zone', () => {
    const res = validateAppleUpload(body({ timeZone: 'Mars/Base' }));
    expect(res.ok && res.upload.timeZone).toBe('Asia/Jerusalem');
  });

  it('drops bad route points, bad heart rates and zero-duration laps, and sorts by time', () => {
    const res = validateAppleUpload(
      body({
        route: [
          { t: 10, lat: 32.1, lng: 34.8 },
          { t: 0, lat: 32.0, lng: 34.8 },
          { t: 5, lat: 0, lng: 0 },
          { t: 6, lat: 95, lng: 34.8 },
          { t: 'x', lat: 32, lng: 34 },
        ],
        heartRate: [{ t: 9, bpm: 150 }, { t: 1, bpm: 10 }, { t: 0, bpm: 120 }, { t: 3, bpm: 300 }],
        laps: [{ durationS: 0, distanceM: 1000 }, { durationS: 300, distanceM: 1000 }],
      }),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.upload.route.map((p) => p.t)).toEqual([0, 10]);
    expect(res.upload.heartRate.map((h) => h.t)).toEqual([0, 9]);
    expect(res.upload.laps).toHaveLength(1);
  });

  it('refuses too many laps', () => {
    const laps = Array.from({ length: 501 }, () => ({ durationS: 1, distanceM: 1 }));
    expect(validateAppleUpload(body({ laps }))).toEqual({ ok: false, error: 'too many samples' });
  });
});

describe('localWallClock', () => {
  it('reads the instant on the athlete wall clock', () => {
    expect(localWallClock('2026-01-10T06:00:00Z', 'Asia/Jerusalem')).toBe('2026-01-10T08:00:00Z');
    expect(localWallClock('2026-07-10T06:00:00Z', 'Asia/Jerusalem')).toBe('2026-07-10T09:00:00Z');
  });

  it('never prints hour 24 at local midnight', () => {
    expect(localWallClock('2026-01-09T22:00:00Z', 'Asia/Jerusalem')).toBe('2026-01-10T00:00:00Z');
  });
});

describe('syntheticGarminActivityId', () => {
  it('is negative, stable, case-insensitive and a safe integer', () => {
    const id = syntheticGarminActivityId(UUID);
    expect(id).toBeLessThan(-(2 ** 52));
    expect(Number.isSafeInteger(id)).toBe(true);
    expect(syntheticGarminActivityId(UUID.toUpperCase())).toBe(id);
  });

  it('differs for UUIDs sharing a prefix', () => {
    expect(syntheticGarminActivityId('11111111-2222-3333-4444-555555555555')).not.toBe(
      syntheticGarminActivityId('11111111-2222-3333-4444-555555555556'),
    );
  });
});

describe('buildAppleStream', () => {
  const route = [0, 10, 20, 30].map((t, i) => ({ t, lat: 32 + i * 0.0001, lng: 34.8, alt: 10 + i }));

  it('needs at least two route points', () => {
    expect(buildAppleStream(upload({ route: route.slice(0, 1) }))).toBeNull();
  });

  it('rescales distance to the workout total and starts at metre 0', () => {
    const s = buildAppleStream(upload({ route, distanceM: 100 }));
    expect(s).not.toBeNull();
    expect(s!.series.d[0]).toBe(0);
    expect(s!.series.d.at(-1)).toBeCloseTo(100, 0);
    expect(s!.sampleCount).toBe(4);
    expect(s!.intervalSec).toBe(10);
    expect(s!.metrics).toEqual(['t', 'd', 'v', 'elev']);
  });

  it('adds hr only when a sample is within 15 s', () => {
    const near = buildAppleStream(upload({ route, heartRate: [{ t: 0, bpm: 140 }] }));
    expect(near!.metrics).toContain('hr');
    const far = buildAppleStream(upload({ route, heartRate: [{ t: 500, bpm: 140 }] }));
    expect(far!.metrics).not.toContain('hr');
  });
});

describe('buildAppleActivityRow', () => {
  it('maps an indoor run with no route to nulls', () => {
    const row = buildAppleActivityRow('ath-1', upload({ indoor: true, name: null, laps: [] }), { shoeId: 's1' });
    expect(row).toMatchObject({
      athlete_id: 'ath-1',
      source: 'apple',
      activity_name: 'ריצה',
      activity_type: 'treadmill_running',
      start_time: '2026-01-10T08:00:00Z',
      distance: 5000,
      duration: 1500,
      average_pace: 300,
      start_lat: null,
      end_lat: null,
      has_polyline: false,
      lap_count: null,
      shoe_id: 's1',
    });
  });

  it('computes lap pace and guards a zero-distance lap', () => {
    const row = buildAppleActivityRow(
      'a',
      upload({
        laps: [
          { startOffsetS: 0, durationS: 300, distanceM: 1000, avgHr: 150.4 },
          { startOffsetS: 300, durationS: 60, distanceM: 0 },
        ],
      }),
    ) as any;
    expect(row.laps[0]).toMatchObject({ averagePace: 300, averageHR: 150, lapIndex: 1 });
    expect(row.laps[1].averagePace).toBeNull();
    expect(row.lap_count).toBe(2);
  });

  it('keeps start and end points and caps stored GPS points', () => {
    const route = Array.from({ length: 6000 }, (_, i) => ({ t: i, lat: 32 + i * 1e-5, lng: 34.8 }));
    const row = buildAppleActivityRow('a', upload({ route })) as any;
    expect(row.gps_points).toHaveLength(5000);
    expect(row.gps_points[0]).toEqual({ lat: route[0].lat, lng: 34.8 });
    expect(row.gps_points.at(-1).lat).toBeCloseTo(route.at(-1)!.lat, 8);
    expect(row.end_lat).toBe(route.at(-1)!.lat);
    expect(row.has_polyline).toBe(true);
  });
});

describe('appleUpgradePatch', () => {
  it('never writes identity, name, shoe or nulls, and keeps the source', () => {
    const patch = appleUpgradePatch({
      athlete_id: 'a', activity_name: 'x', shoe_id: 's', garmin_activity_id: -5,
      calories: null, distance: 5000, gps_points: [], has_polyline: false, laps: [],
    });
    expect(patch).toEqual({ distance: 5000, source: 'apple' });
  });

  it('keeps a real route together with has_polyline', () => {
    const patch = appleUpgradePatch({ gps_points: [{ lat: 1, lng: 2 }, { lat: 1, lng: 3 }], has_polyline: true });
    expect(patch).toMatchObject({ has_polyline: true });
  });
});

describe('enrichmentPatch', () => {
  it('fills only what the stored row lacks', () => {
    const row = {
      gps_points: [{}, {}], start_lat: 1, start_lng: 2, end_lat: 3, end_lng: 4,
      laps: [{}], lap_count: 1, provider_plan_id: 'p', average_hr: 150, max_hr: 170, calories: 300,
    };
    const patch = enrichmentPatch({ has_polyline: false, laps: [], provider_plan_id: null, average_hr: null, max_hr: 160, calories: null }, row);
    expect(patch).toMatchObject({ has_polyline: true, lap_count: 1, provider_plan_id: 'p', average_hr: 150, calories: 300 });
    expect(patch).not.toHaveProperty('max_hr');
  });

  it('is empty when the stored row is complete', () => {
    const stored = { has_polyline: true, laps: [{}], provider_plan_id: 'p', average_hr: 1, max_hr: 1, calories: 1, elevation_gain: 1, avg_cadence: 1 };
    expect(enrichmentPatch(stored, { gps_points: [{}, {}], laps: [{}], provider_plan_id: 'q', average_hr: 9 })).toEqual({});
  });
});
