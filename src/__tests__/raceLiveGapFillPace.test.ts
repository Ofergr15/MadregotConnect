import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, uid } from './helpers/memory-db';
import { estimatedMetres, measuredEtaSec, measuredPart } from '@/lib/race-live/gap-fill';
import { phoneEtaSec } from '@/lib/race-live/phone';
import { resetSpectatorCache } from '@/lib/race-live/spectator';

/**
 * Task 259 (on #320): an estimated offline segment is FLAGGED on the board (position.estimatedM)
 * and EXCLUDED FROM PACE (position.etaSec uses the measured distance over the measured time).
 * Native-side contract: docs/race-live.md, "Offline gap fill".
 */

describe('measured part (pure)', () => {
  it('takes the estimated metres AND their offline seconds out', () => {
    const row = { distance_m: 15_864, elapsed_sec: 4640, gap_fill_m: 614, gap_fill_sec: 180 };
    expect(estimatedMetres(row)).toBe(614);
    expect(measuredPart(row)).toEqual({ distanceM: 15_250, elapsedSec: 4460 });
    expect(measuredEtaSec(row)).toBe(phoneEtaSec(15_250, 4460));
    expect(measuredEtaSec(row)).not.toBe(phoneEtaSec(15_864, 4640));
  });
  it('no estimate (null / 0 / missing columns): the stored row as is', () => {
    for (const extra of [{}, { gap_fill_m: null, gap_fill_sec: null }, { gap_fill_m: 0, gap_fill_sec: 99 }]) {
      const row = { distance_m: 15_000, elapsed_sec: 4400, ...extra };
      expect(estimatedMetres(row)).toBeNull();
      expect(measuredEtaSec(row)).toBe(phoneEtaSec(15_000, 4400));
    }
  });
});

// ── through the real routes: a restarted phone, then a fan's board ───────────
const EVENT = uid();
const RUNNER = uid();
const STEADY = uid();
const FAN = uid();
const resolveVerifiedCaller = vi.fn();
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: (r: Request) => resolveVerifiedCaller(r) }));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async () => true, enablementRows: async () => [] }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { POST } = await import('@/app/api/race-live/[eventId]/position/route');
const { GET } = await import('@/app/api/race-live/[eventId]/route');

const START = Date.parse('2026-12-06T08:15:00Z');
const ctx = { params: Promise.resolve({ eventId: EVENT }) };
const as = (athleteId: string) => resolveVerifiedCaller.mockResolvedValue({ denied: null, caller: { athleteId, isStaff: false, isSuperUser: false, role: 'runner', email: 'x' } });
const post = (body: Record<string, unknown>) => POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as never, ctx);
const at = (ms: number) => new Date(ms).toISOString();
const LAT = 39.47, LON = -0.37;

function seed(gapColumns = true) {
  const pos = ['event_id', 'athlete_id', 'lat', 'lon', 'distance_m', 'elapsed_sec', 'at'];
  db = createMemoryDb({
    schema: {
      race_live_config: ['event_id', 'source', 'active', 'last_polled_at', 'poll_from', 'poll_to'],
      race_entries: ['event_id', 'athlete_id', 'bib', 'live_opt_out', 'goal_sec', 'livetrack_url', 'livetrack_state'],
      race_splits: ['event_id', 'athlete_id', 'point', 'elapsed_sec', 'source', 'recorded_at'],
      race_positions: gapColumns ? [...pos, 'gap_fill_m', 'gap_fill_sec'] : pos,
      race_map_viewers: ['event_id', 'athlete_id'],
      athletes: ['id', 'name', 'avatar_url', 'group_id'],
      event_group_assignments: ['event_id', 'athlete_id', 'group_id'],
    },
    unique: { race_positions: [['event_id', 'athlete_id']], race_map_viewers: [['event_id', 'athlete_id']] },
  });
  db.tables.race_live_config.push({ event_id: EVENT, source: 'manual', active: true, last_polled_at: null, poll_from: '2026-12-06T07:45:00Z', poll_to: '2026-12-06T14:45:00Z' });
  for (const id of [RUNNER, STEADY]) db.tables.race_entries.push({ event_id: EVENT, athlete_id: id, bib: null, live_opt_out: false, goal_sec: null });
  db.tables.athletes.push({ id: RUNNER, name: 'Restarted', avatar_url: null }, { id: STEADY, name: 'Steady', avatar_url: null }, { id: FAN, name: 'Fan', avatar_url: null });
  db.tables.race_map_viewers.push({ event_id: EVENT, athlete_id: FAN });
}

async function race() {
  vi.setSystemTime(START);
  as(RUNNER);
  await post({ lat: LAT, lon: LON, distanceM: 15_000, elapsedSec: 4400, at: at(START) });
  as(STEADY);
  await post({ lat: LAT, lon: LON, distanceM: 14_000, elapsedSec: 4400, at: at(START) });
  // RUNNER's phone is off 180 s, then a new session: 60 s / 250 m.
  const t = START + 240_000;
  vi.setSystemTime(t);
  as(RUNNER);
  const res = await post({ lat: LAT + 0.004, lon: LON, distanceM: 250, elapsedSec: 60, at: at(t), resume: true });
  as(FAN);
  const board = await (await GET(new Request('http://x') as never, ctx)).json();
  return { resumed: await res.json(), board };
}

describe('board with an estimated segment', () => {
  beforeEach(() => { seed(); resetSpectatorCache(); vi.useFakeTimers(); vi.unstubAllEnvs(); });

  it('flag on: the restarted runner is flagged with the estimated metres, and the ETA ignores them', async () => {
    vi.stubEnv('RACE_LIVE_GAP_FILL', '1');
    const { resumed, board } = await race();
    const gap = resumed.estimatedGapM as number;
    expect(gap).toBeGreaterThan(0);
    const r = board.runners.find((x: { athleteId: string }) => x.athleteId === RUNNER).position;
    expect(r).toMatchObject({ distanceM: 15_250 + gap, elapsedSec: 4640, estimatedM: gap });
    // measured: 15 250 m in 4 640 − 180 s — not (15 250 + gap) m in 4 640 s
    expect(r.etaSec).toBe(phoneEtaSec(15_250, 4460));
    expect(r.etaSec).not.toBe(phoneEtaSec(15_250 + gap, 4640));
    const s = board.runners.find((x: { athleteId: string }) => x.athleteId === STEADY).position;
    expect(s).toMatchObject({ estimatedM: null, etaSec: phoneEtaSec(14_000, 4400) });
  });

  it('flag off: nothing estimated, nothing flagged', async () => {
    const { board } = await race();
    const r = board.runners.find((x: { athleteId: string }) => x.athleteId === RUNNER).position;
    expect(r).toMatchObject({ distanceM: 15_250, estimatedM: null, etaSec: phoneEtaSec(15_250, 4640) });
  });

  it('migrations 365/384 not applied: the board still reads positions (no flag, plain ETA)', async () => {
    seed(false);
    vi.stubEnv('RACE_LIVE_GAP_FILL', '1');
    const { board } = await race();
    const r = board.runners.find((x: { athleteId: string }) => x.athleteId === RUNNER).position;
    expect(r).toMatchObject({ distanceM: 15_250, estimatedM: null });
  });
});
