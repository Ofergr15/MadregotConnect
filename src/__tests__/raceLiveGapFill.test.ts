import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { estimateGapM, gapFillEnabled, haversineM, MAX_GAP_SEC, MAX_GAP_SPEED_MPS } from '@/lib/race-live/gap-fill';

/**
 * Task 215 (the #250 dry-run finding): a phone restarted mid-race lost the distance run while it
 * was off. With RACE_LIVE_GAP_FILL=1 the server estimates it from the next fresh position —
 * distance only, marked in race_positions.gap_fill_m (migration 365). Default off.
 */

const EVENT = uid();
const RUNNER = uid();
const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
// U21 youth gate (migration 414) is not under test here: an adult runner.
vi.mock('@/lib/youth/world', async (orig) => ({ ...(await orig<object>()), isYouthCaller: async () => false, youthAthleteIds: async () => ({ ids: new Set<string>(), failed: false }) }));
const { POST } = await import('@/app/api/race-live/[eventId]/position/route');

const START = Date.parse('2026-12-06T08:15:00Z');
const ctx = { params: Promise.resolve({ eventId: EVENT }) };
const post = (body: Record<string, unknown>) => POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as never, ctx);
const at = (ms: number) => new Date(ms).toISOString();
// Valencia-ish; ~111 m per 0.001° of latitude.
const LAT = 39.47, LON = -0.37;

function seed(withColumn = true, withSec = withColumn) {
  const cols = ['event_id', 'athlete_id', 'lat', 'lon', 'distance_m', 'elapsed_sec', 'at'];
  db = createMemoryDb({
    schema: {
      race_live_config: ['event_id', 'active', 'poll_from', 'poll_to'],
      race_entries: ['event_id', 'athlete_id', 'live_opt_out'],
      race_positions: withColumn ? [...cols, 'gap_fill_m', ...(withSec ? ['gap_fill_sec'] : [])] : cols,
    },
    unique: { race_positions: [['event_id', 'athlete_id']] },
  });
  db.tables.race_live_config.push({ event_id: EVENT, active: true, poll_from: '2026-12-06T07:45:00Z', poll_to: '2026-12-06T14:45:00Z' });
  db.tables.race_entries.push({ event_id: EVENT, athlete_id: RUNNER, live_opt_out: false });
}

/** 15 km in 4400 s (≈3.41 m/s), then the phone is off 180 s, then 60 s / 250 m of a new session. */
async function restartScenario() {
  await post({ lat: LAT, lon: LON, distanceM: 15_000, elapsedSec: 4400, at: at(START) });
  const t = START + 240_000;
  vi.setSystemTime(t);
  return post({ lat: LAT + 0.004, lon: LON, distanceM: 250, elapsedSec: 60, at: at(t), resume: true });
}

describe('estimateGapM (pure)', () => {
  const prev = { distance_m: 15_000, elapsed_sec: 4400, at: at(START), lat: LAT, lon: LON };
  const next = (o: Record<string, unknown> = {}) => ({ lat: LAT, lon: LON, distanceM: 250, elapsedSec: 60, at: at(START + 240_000), ...o });

  it('offline time × the runner\'s own pace so far', () => {
    // 240 s between points − 60 s of the new session = 180 s off × 15000/4400 m/s.
    expect(estimateGapM(prev, next())).toBe(Math.round(180 * (15_000 / 4400)));
  });
  it('never less than the straight line from the last point, minus the new session', () => {
    const far = next({ lat: LAT + 0.0099 }); // ~1100 m away
    const straight = haversineM({ lat: LAT, lon: LON }, far);
    expect(estimateGapM(prev, far)).toBe(Math.round(Math.min(straight - 250, 180 * MAX_GAP_SPEED_MPS)));
  });
  it('never faster than the speed cap', () => {
    expect(estimateGapM({ ...prev, elapsed_sec: 1000 }, next())).toBe(Math.round(180 * MAX_GAP_SPEED_MPS));
  });
  it('nothing when there was no off time, the outage is too long, or there is no pace and no position', () => {
    expect(estimateGapM(prev, next({ at: at(START + 60_000) }))).toBe(0);
    expect(estimateGapM(prev, next({ at: at(START + (MAX_GAP_SEC + 120) * 1000) }))).toBe(0);
    expect(estimateGapM({ ...prev, distance_m: 300, lat: null, lon: null }, next())).toBe(0);
  });
  it('the flag reads RACE_LIVE_GAP_FILL, off by default', () => {
    expect(gapFillEnabled({})).toBe(false);
    expect(gapFillEnabled({ RACE_LIVE_GAP_FILL: '0' })).toBe(false);
    expect(gapFillEnabled({ RACE_LIVE_GAP_FILL: '1' })).toBe(true);
  });
});

describe('POST position with a restarted phone', () => {
  beforeEach(() => {
    seed();
    vi.useFakeTimers();
    vi.setSystemTime(START);
    resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId: RUNNER, isStaff: false, isSuperUser: false } });
    vi.unstubAllEnvs();
  });

  it('flag off (default): unchanged — the offline distance is not filled', async () => {
    const body = await (await restartScenario()).json();
    expect(body).toMatchObject({ resumed: true, baseDistanceM: 15_000, distanceM: 15_250 });
    expect(body.estimatedGapM).toBeUndefined();
    expect(db.tables.race_positions[0].gap_fill_m ?? null).toBeNull();
  });

  it('flag on: the gap is added to the distance and marked as estimated', async () => {
    vi.stubEnv('RACE_LIVE_GAP_FILL', '1');
    const gap = Math.round(180 * (15_000 / 4400));
    const body = await (await restartScenario()).json();
    expect(body).toMatchObject({ resumed: true, estimatedGapM: gap, baseDistanceM: 15_000 + gap, distanceM: 15_250 + gap });
    expect(db.tables.race_positions[0]).toMatchObject({ distance_m: 15_250 + gap, gap_fill_m: gap, gap_fill_sec: 180, elapsed_sec: 4400 + 240 });
    // The phone then sends cumulative numbers on the new base; the estimate mark stays on the row.
    vi.setSystemTime(START + 300_000);
    const later = await post({ lat: LAT, lon: LON, distanceM: 15_000 + gap + 450, elapsedSec: 120, at: at(START + 300_000) });
    expect(later.status).toBe(200);
    expect(db.tables.race_positions[0]).toMatchObject({ distance_m: 15_450 + gap, gap_fill_m: gap });
  });

  it('flag on, a plain (non-resume) post: nothing is filled', async () => {
    vi.stubEnv('RACE_LIVE_GAP_FILL', '1');
    await post({ lat: LAT, lon: LON, distanceM: 15_000, elapsedSec: 4400, at: at(START) });
    vi.setSystemTime(START + 240_000);
    const body = await (await post({ lat: LAT, lon: LON, distanceM: 15_700, elapsedSec: 4640, at: at(START + 240_000) })).json();
    expect(body.estimatedGapM).toBeUndefined();
    expect(db.tables.race_positions[0].distance_m).toBe(15_700);
  });

  it('flag on, 365 in but 384 (gap_fill_sec) missing: the resume still works, just unfilled', async () => {
    seed(true, false);
    vi.stubEnv('RACE_LIVE_GAP_FILL', '1');
    const res = await restartScenario();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ resumed: true, distanceM: 15_250 });
    expect(db.tables.race_positions[0].gap_fill_m ?? null).toBeNull();
  });

  it('flag on but migration 365 missing: the resume still works, just unfilled', async () => {
    seed(false);
    vi.stubEnv('RACE_LIVE_GAP_FILL', '1');
    const res = await restartScenario();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ resumed: true, distanceM: 15_250 });
  });
});
