import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * S5 (flag `youth_no_gps_store`, default off): the syncs store no GPS for a U21 youth's run. Write-time only — the
 * GPS columns are left out of the write (never nulled), so nothing already stored is deleted. Fails closed.
 */
const h = vi.hoisted(() => ({ flag: true, youth: { ids: new Set<string>(), failed: false } }));
vi.mock('@/lib/youth/flag-guard', () => ({ youthGuardOn: async () => h.flag }));
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), youthAthleteIds: async () => h.youth }));

beforeEach(() => {
  h.flag = true;
  h.youth = { ids: new Set(['youth-1']), failed: false };
});

const ROW = {
  athlete_id: 'youth-1', distance: 10000, duration: 3000, average_hr: 150, laps: [{ d: 1000 }],
  start_lat: 32.1, start_lng: 34.8, end_lat: 32.2, end_lng: 34.9, location_name: 'Yarkon Park',
  gps_points: [{ lat: 32.1, lng: 34.8 }], has_polyline: true, strava_gpx_url: 'gpx://x', route_preview: 'p',
};

describe('omitStoredGps', () => {
  it('leaves every place/route column OUT (not null) and keeps the run', async () => {
    const { omitStoredGps, STORED_GPS_COLUMNS } = await import('@/lib/youth/no-gps-store');
    const out = omitStoredGps(ROW);
    for (const k of STORED_GPS_COLUMNS) expect(k in out, k).toBe(false);
    expect(out).toMatchObject({ athlete_id: 'youth-1', distance: 10000, duration: 3000, average_hr: 150, laps: [{ d: 1000 }] });
  });
});

describe('youthGpsStoreGuard', () => {
  it('flag on: a youth is withheld, an adult is not', async () => {
    const { youthGpsStoreGuard } = await import('@/lib/youth/no-gps-store');
    const g = await youthGpsStoreGuard({} as never);
    expect(g('youth-1')).toBe(true);
    expect(g('adult-1')).toBe(false);
  });

  it('flag on + failed youth read: withheld for everyone (fails closed)', async () => {
    h.youth = { ids: new Set(), failed: true };
    const { youthGpsStoreWithheld } = await import('@/lib/youth/no-gps-store');
    expect(await youthGpsStoreWithheld({} as never, 'adult-1')).toBe(true);
  });

  it('flag off (the default): nothing withheld', async () => {
    h.flag = false;
    const { youthGpsStoreWithheld } = await import('@/lib/youth/no-gps-store');
    expect(await youthGpsStoreWithheld({} as never, 'youth-1')).toBe(false);
  });
});

describe('every activity writer asks the guard (source pins)', () => {
  const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
  it('Strava sync: new rows and the summary-polyline route repair', () => {
    const s = src('src/app/api/strava/sync-activities/route.ts');
    expect(s).toMatch(/const row = noYouthGps\(athlete\.id\) \? omitStoredGps\(fullRow\) : fullRow;/);
    expect(s).toMatch(/if \(\(route \|\| claimsRoute\) && !noYouthGps\(athlete\.id\)\)/);
  });
  it('Strava enrich: no trace, no GPX file', () => {
    const s = src('src/lib/strava/enrich.ts');
    expect(s).toMatch(/const gps_points = noGps \? \[\] : streamsToGpsPoints\(streams\);/);
    expect(s).toMatch(/if \(!noGps && streams\.latlng\?\.data\?\.length\)/);
  });
  it('Strava route backfill skips a youth row', () => {
    expect(src('src/lib/strava/backfill-routes.ts')).toMatch(/if \(noYouthGps\(row\.athlete_id\)\) continue;/);
  });
  it('Garmin sync: new rows + upgrades, and the detail backfill', () => {
    const s = src('src/app/api/garmin/sync-activities/route.ts');
    // Every built row, new or upgrade, right after it is built and before anything is written.
    expect(s).toMatch(/if \(noYouthGps\(athlete\.id\)\) rows\[at\] = omitStoredGps\(rows\[at\]\);\s+if \(at >= newActivities\.length\)/);
    expect(s).toMatch(/const noGpsHere = noYouthGps\(act\.athlete_id\);/);
    expect(s).toMatch(/if \(!noGpsHere && has_polyline\)/);
  });
  it('Garmin history backfill, Garmin activity-details cache, Apple Watch ingest', () => {
    expect(src('src/lib/garmin/history-backfill.ts')).toMatch(/const scalars = noGps \? omitStoredGps\(/);
    expect(src('src/app/api/garmin/activity-details/route.ts')).toMatch(/youthGpsStoreWithheld\(supabase, athleteId\)\) \? omitStoredGps\(/);
    expect(src('src/lib/watch/activity-ingest.ts')).toMatch(/youthGpsStoreWithheld\(db as never, athleteId\)\) \? omitStoredGps\(built\) : built;/);
  });
});
