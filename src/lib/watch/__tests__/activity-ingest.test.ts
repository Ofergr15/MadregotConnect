import { describe, it, expect } from 'vitest';
import {
  validateAppleUpload,
  localWallClock,
  syntheticGarminActivityId,
  buildAppleStream,
  buildAppleActivityRow,
  appleUpgradePatch,
  enrichmentPatch,
  APPLE_SOURCE,
  DEFAULT_TIME_ZONE,
  type AppleActivityUploadV1,
} from '../activity-ingest';

const UUID = '3f2a9c1e-5b7d-4e8a-9c0b-1a2b3c4d5e6f';

function body(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    appleWorkoutUuid: UUID,
    startDate: '2026-09-08T03:30:00Z',
    endDate: '2026-09-08T04:30:00Z',
    distanceM: 10_000,
    durationS: 3_600,
    ...over,
  };
}

function upload(over: Partial<AppleActivityUploadV1> = {}): AppleActivityUploadV1 {
  return {
    appleWorkoutUuid: UUID,
    workoutPlanId: null,
    startDate: '2026-09-08T03:30:00Z',
    endDate: '2026-09-08T04:30:00Z',
    timeZone: DEFAULT_TIME_ZONE,
    indoor: false,
    name: null,
    distanceM: 10_000,
    durationS: 3_600,
    energyKcal: null,
    avgHr: null,
    maxHr: null,
    elevationGainM: null,
    avgCadence: null,
    laps: [],
    route: [],
    heartRate: [],
    ...over,
  };
}

describe('validateAppleUpload', () => {
  it('accepts a minimal upload and normalises the uuid', () => {
    const r = validateAppleUpload(body({ appleWorkoutUuid: UUID.toUpperCase() }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.upload.appleWorkoutUuid).toBe(UUID);
      expect(r.upload.timeZone).toBe(DEFAULT_TIME_ZONE);
      expect(r.upload.indoor).toBe(false);
    }
  });

  it('rejects an unknown schema, version and a bad uuid', () => {
    expect(validateAppleUpload(body({ schema: 'other' }))).toEqual({ ok: false, error: 'unknown schema' });
    expect(validateAppleUpload(body({ version: 2 }))).toEqual({ ok: false, error: 'unsupported version' });
    expect(validateAppleUpload(body({ appleWorkoutUuid: 'nope' })).ok).toBe(false);
    expect(validateAppleUpload(body({ workoutPlanId: 'nope' })).ok).toBe(false);
  });

  it('rejects bad dates, a 48h+ workout and one in the future', () => {
    expect(validateAppleUpload(body({ startDate: 'x' })).ok).toBe(false);
    expect(validateAppleUpload(body({ endDate: '2026-09-08T03:30:00Z' })).ok).toBe(false);
    expect(validateAppleUpload(body({ endDate: '2026-09-11T04:30:00Z' }))).toEqual({ ok: false, error: 'workout longer than 48h' });
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const later = new Date(Date.now() + 7_200_000).toISOString();
    expect(validateAppleUpload(body({ startDate: future, endDate: later }))).toEqual({ ok: false, error: 'workout in the future' });
  });

  it('rejects out-of-range distance and duration', () => {
    expect(validateAppleUpload(body({ distanceM: -1 })).ok).toBe(false);
    expect(validateAppleUpload(body({ distanceM: 400_001 })).ok).toBe(false);
    expect(validateAppleUpload(body({ distanceM: 'far' })).ok).toBe(false);
    expect(validateAppleUpload(body({ durationS: 0 })).ok).toBe(false);
    expect(validateAppleUpload(body({ durationS: 48 * 3600 + 1 })).ok).toBe(false);
  });

  it('falls back to the default zone for an invalid timeZone', () => {
    const r = validateAppleUpload(body({ timeZone: 'Not/AZone' }));
    expect(r.ok && r.upload.timeZone).toBe(DEFAULT_TIME_ZONE);
    const ok = validateAppleUpload(body({ timeZone: 'Europe/London' }));
    expect(ok.ok && ok.upload.timeZone).toBe('Europe/London');
  });

  it('drops junk route points, HR samples and empty laps, and sorts by time', () => {
    const r = validateAppleUpload(body({
      route: [
        { t: 10, lat: 32.1, lng: 34.8 },
        { t: 5, lat: 32.0, lng: 34.7 },
        { t: 7, lat: 0, lng: 0 },
        { t: 8, lat: 95, lng: 34.8 },
        { t: 9, lat: 32.0, lng: 190 },
        { t: 'x', lat: 32.0, lng: 34.8 },
      ],
      heartRate: [{ t: 2, bpm: 150 }, { t: 1, bpm: 10 }, { t: 0, bpm: 300 }, { t: 3, bpm: 140 }],
      laps: [{ durationS: 0, distanceM: 1000 }, { durationS: 300, distanceM: 1000 }],
    }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.upload.route.map((p) => p.t)).toEqual([5, 10]);
      expect(r.upload.heartRate.map((h) => h.bpm)).toEqual([150, 140]);
      expect(r.upload.laps).toHaveLength(1);
    }
  });

  it('refuses too many samples', () => {
    const r = validateAppleUpload(body({ laps: new Array(501).fill({ durationS: 1, distanceM: 1 }) }));
    expect(r).toEqual({ ok: false, error: 'too many samples' });
  });

  it('trims and caps the name', () => {
    const r = validateAppleUpload(body({ name: `  ${'x'.repeat(200)}  ` }));
    expect(r.ok && r.upload.name?.length).toBe(120);
    const blank = validateAppleUpload(body({ name: '   ' }));
    expect(blank.ok && blank.upload.name).toBeNull();
  });
});

describe('localWallClock', () => {
  it('reads the instant on the athlete wall clock, in Convention A shape', () => {
    // Israel is UTC+3 in September (DST).
    expect(localWallClock('2026-09-08T03:30:00Z', 'Asia/Jerusalem')).toBe('2026-09-08T06:30:00Z');
    // ...and UTC+2 in December.
    expect(localWallClock('2026-12-08T03:30:00Z', 'Asia/Jerusalem')).toBe('2026-12-08T05:30:00Z');
  });

  it('rolls over the date across midnight and never prints hour 24', () => {
    expect(localWallClock('2026-09-08T21:30:00Z', 'Asia/Jerusalem')).toBe('2026-09-09T00:30:00Z');
    expect(localWallClock('2026-09-08T21:00:00Z', 'UTC')).toBe('2026-09-08T21:00:00Z');
  });
});

describe('syntheticGarminActivityId', () => {
  it('is stable, case-insensitive, negative, and a safe integer', () => {
    const a = syntheticGarminActivityId(UUID);
    expect(a).toBe(syntheticGarminActivityId(UUID.toUpperCase()));
    expect(a).toBeLessThan(-(2 ** 52));
    expect(Number.isSafeInteger(a)).toBe(true);
  });

  it('differs for uuids that share a prefix', () => {
    const other = UUID.slice(0, -1) + '0';
    expect(syntheticGarminActivityId(other)).not.toBe(syntheticGarminActivityId(UUID));
  });
});

describe('buildAppleStream', () => {
  it('needs at least two route points', () => {
    expect(buildAppleStream(upload())).toBeNull();
    expect(buildAppleStream(upload({ route: [{ t: 0, lat: 32, lng: 34 }] }))).toBeNull();
  });

  it('rescales the route to the workout distance and carries HR and elevation', () => {
    const route = [0, 1, 2, 3].map((i) => ({ t: i * 10, lat: 32 + i * 0.001, lng: 34.8, alt: 10 + i }));
    const s = buildAppleStream(upload({
      distanceM: 300,
      route,
      heartRate: [{ t: 0, bpm: 120 }, { t: 10, bpm: 130 }, { t: 20, bpm: 140 }, { t: 30, bpm: 150 }],
    }));
    expect(s).not.toBeNull();
    expect(s!.series.t).toEqual([0, 10, 20, 30]);
    expect(s!.series.d[0]).toBe(0);
    expect(s!.series.d[3]).toBeCloseTo(300, 0);
    expect(s!.series.v?.[0]).toBe(0);
    expect(s!.series.hr).toEqual([120, 130, 140, 150]);
    expect(s!.series.elev).toEqual([10, 11, 12, 13]);
    expect(s!.metrics).toEqual(['t', 'd', 'v', 'hr', 'elev']);
    expect(s!.intervalSec).toBe(10);
  });

  it('omits hr and elev when there is none, and ignores HR farther than 15 s away', () => {
    const route = [0, 1].map((i) => ({ t: i * 60, lat: 32 + i * 0.001, lng: 34.8 }));
    const s = buildAppleStream(upload({ route, heartRate: [{ t: 1000, bpm: 150 }] }));
    expect(s!.metrics).toEqual(['t', 'd', 'v']);
    expect(s!.series.hr).toBeUndefined();
    expect(s!.series.elev).toBeUndefined();
  });
});

describe('buildAppleActivityRow', () => {
  it('maps a treadmill run with no route', () => {
    const row = buildAppleActivityRow('ath-1', upload({ indoor: true, energyKcal: 612.4 }));
    expect(row.activity_type).toBe('treadmill_running');
    expect(row.activity_name).toBe('ריצה');
    expect(row.source).toBe(APPLE_SOURCE);
    expect(row.start_time).toBe('2026-09-08T06:30:00Z');
    expect(row.average_pace).toBe(360);
    expect(row.calories).toBe(612);
    expect(row.start_lat).toBeNull();
    expect(row.has_polyline).toBe(false);
    expect(row.lap_count).toBeNull();
    expect(row.shoe_id).toBeNull();
  });

  it('has no pace for a zero-distance workout and builds laps', () => {
    const row = buildAppleActivityRow('ath-1', upload({
      distanceM: 0,
      laps: [
        { startOffsetS: 0, durationS: 300, distanceM: 1000, avgHr: 150.4, maxHr: null, avgCadence: 170, elevationGainM: 4 },
        { startOffsetS: 300, durationS: 60, distanceM: 0 },
      ],
    }), { shoeId: 'shoe-1' });
    expect(row.average_pace).toBeNull();
    expect(row.shoe_id).toBe('shoe-1');
    const laps = row.laps as Array<Record<string, unknown>>;
    expect(laps[0]).toMatchObject({ averagePace: 300, averageHR: 150, lapIndex: 1, averageCadence: 170, elevationGain: 4 });
    expect(laps[0]).not.toHaveProperty('averagePower');
    expect(laps[1].averagePace).toBeNull();
    expect(row.lap_count).toBe(2);
  });

  it('decimates a long route to 5000 points keeping both ends', () => {
    const route = Array.from({ length: 12_000 }, (_, i) => ({ t: i, lat: 32 + i * 1e-6, lng: 34.8 }));
    const row = buildAppleActivityRow('ath-1', upload({ route }));
    const gps = row.gps_points as Array<{ lat: number; lng: number }>;
    expect(gps).toHaveLength(5_000);
    expect(gps[0].lat).toBe(route[0].lat);
    expect(gps[4_999].lat).toBe(route[11_999].lat);
    expect(row.end_lat).toBe(route[11_999].lat);
    expect(row.has_polyline).toBe(true);
  });
});

describe('appleUpgradePatch', () => {
  it('never writes identity, name, shoe or nulls, and marks the source', () => {
    const row = buildAppleActivityRow('ath-1', upload({ avgHr: 150 }), { shoeId: 'shoe-1' });
    const patch = appleUpgradePatch(row);
    for (const k of ['athlete_id', 'activity_name', 'shoe_id', 'garmin_activity_id']) expect(patch).not.toHaveProperty(k);
    expect(Object.values(patch)).not.toContain(null);
    expect(patch.source).toBe(APPLE_SOURCE);
    expect(patch.average_hr).toBe(150);
  });

  it('drops empty gps_points together with has_polyline, and empty laps', () => {
    const patch = appleUpgradePatch({ gps_points: [], has_polyline: false, laps: [], distance: 5000 });
    expect(patch).toEqual({ distance: 5000, source: APPLE_SOURCE });
  });
});

describe('enrichmentPatch', () => {
  it('adds a late route and laps without overwriting what is stored', () => {
    const row = {
      gps_points: [{ lat: 1, lng: 1 }, { lat: 2, lng: 2 }], start_lat: 1, start_lng: 1, end_lat: 2, end_lng: 2,
      laps: [{ distance: 1000 }], lap_count: 1, provider_plan_id: 'plan', average_hr: 150, calories: 500,
    };
    const patch = enrichmentPatch({ has_polyline: false, laps: [], average_hr: 140, calories: null }, row);
    expect(patch).toMatchObject({ has_polyline: true, lap_count: 1, provider_plan_id: 'plan', calories: 500 });
    expect(patch).not.toHaveProperty('average_hr');
  });

  it('is empty when the stored row already has everything', () => {
    const row = { gps_points: [{}, {}], laps: [{}], lap_count: 1, provider_plan_id: 'p', average_hr: 1 };
    const stored = { has_polyline: true, laps: [{}], provider_plan_id: 'x', average_hr: 2 };
    expect(enrichmentPatch(stored, row)).toEqual({});
  });
});
