import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';
import { withoutVerdict, type Workout } from '@/lib/run-analysis/workout';

/**
 * ROLE-AUDIT S1: /api/activities/analysis gave a teammate the runner's verdict against the plan —
 * per-rep target / targetLo / targetHi / onTarget, the hit count, the average target, the plan rows'
 * ok / slow / fast — and `similar[]`, the runner's last comparable workouts. Now those are the
 * runner's and staff's only; a teammate keeps what was run (steps, lengths, paces, heart rate).
 * REAL handler and REAL run-analysis/workout module, I/O mocked (harness of analysisHiddenStatsHr). Synthetic data only.
 */
const ACT = '00000000-0000-4000-8000-000000000c01';
const OWNER = 'owner-athlete';
const h = vi.hoisted(() => ({
  caller: null as null | Record<string, unknown>,
  feed: { data: [] as unknown[], error: null as unknown },
  runnerAllowsHr: true,
  similarReads: 0,
}));

vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: vi.fn(async () => ({ denied: null, caller: h.caller })),
}));
vi.mock('@/lib/auth/pending-athletes', () => ({ isPendingAthlete: vi.fn(async () => false), seesPending: () => false }));
vi.mock('@/lib/athletes/hr-trace-privacy', async (o) => ({
  ...(await o<typeof import('@/lib/athletes/hr-trace-privacy')>()),
  readHrTracePublic: vi.fn(async () => h.runnerAllowsHr),
}));

// 2 km warm-up, 5 × (1000 m in 210 s = 3:30/km, 400 m jog), 1 km cool-down — as Garmin stamps
// a structured workout's laps.
type Lap = { distance: number; duration: number; averageHR: number; maxHR: number; intensityType: string; wktStepIndex: number };
const LAPS: Lap[] = [{ distance: 2000, duration: 600, averageHR: 135, maxHR: 142, intensityType: 'WARMUP', wktStepIndex: 0 }];
for (let i = 0; i < 5; i++) {
  LAPS.push({ distance: 1000, duration: 210, averageHR: 171 + i, maxHR: 178 + i, intensityType: 'ACTIVE', wktStepIndex: 2 });
  LAPS.push({ distance: 400, duration: 150, averageHR: 140, maxHR: 150, intensityType: 'RECOVERY', wktStepIndex: 3 });
}
LAPS.push({ distance: 1000, duration: 330, averageHR: 138, maxHR: 145, intensityType: 'COOLDOWN', wktStepIndex: 4 });
const STEPS = [
  { stepIndex: 0, intensity: 'WARMUP', distanceM: 2000 },
  { stepIndex: 1, iterations: 5 },
  { stepIndex: 2, intensity: 'INTERVAL', distanceM: 1000, repeatFrom: 1, notes: '3:30' },
  { stepIndex: 3, intensity: 'RECOVERY', distanceM: 400, repeatFrom: 1 },
  { stepIndex: 4, intensity: 'COOLDOWN', distanceM: 1000 },
];
const T: number[] = []; const D: number[] = []; const CAD: number[] = []; const HR: number[] = [];
{
  let t = 0; let d = 0;
  for (const l of LAPS) for (let s = 0; s < l.duration; s++) {
    t++; d += l.distance / l.duration;
    T.push(t); D.push(d); CAD.push(l.intensityType === 'ACTIVE' ? 190 : 170); HR.push(l.averageHR);
  }
}
vi.mock('@/lib/garmin/stream-store', () => ({ loadActivityStream: vi.fn(async () => ({ series: { t: T, d: D, cad: CAD, hr: HR }, laps: LAPS })) }));
vi.mock('@/lib/supabase/paginate', () => ({ fetchAllRows: vi.fn(async () => []) }));
vi.mock('@/lib/prs/attach-laps', () => ({ attachLapsForPrs: vi.fn(async (_a: unknown, _b: unknown, r: unknown) => r) }));
vi.mock('@/lib/prs/overrides-store', () => ({ readPrOverrides: vi.fn(async () => []) }));
vi.mock('@/lib/prs/exclusions-store', () => ({ readPrExclusions: vi.fn(async () => []) }));

const ROW = { id: ACT, athlete_id: OWNER, start_time: '2026-11-19T06:00:00+00:00', distance: 10000, duration: 2730, average_pace: 273,
  start_lat: null, start_lng: null, laps: LAPS, executed_workout: { steps: STEPS } };
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const b: any = {
        select: () => b, or: () => b, eq: () => b, neq: () => b, not: () => { h.similarReads++; return b; }, gte: () => b, lte: () => b, lt: () => b, in: () => b,
        limit: () => b, order: () => b, range: () => b,
        maybeSingle: async () => ({ data: table === 'athlete_activities' ? ROW : null, error: null }),
        then: (ok: any, bad: any) => Promise.resolve(table === 'feed_items' ? h.feed : { data: [], error: null }).then(ok, bad),
      };
      return b;
    },
  }),
}));

const asOwner = () => { h.caller = { athleteId: OWNER, isStaff: false, isSuperUser: false }; };
const asStaff = () => { h.caller = { athleteId: 'coach', isStaff: true, isSuperUser: false }; };
const asTeammate = () => { h.caller = { athleteId: 'teammate', isStaff: false, isSuperUser: false }; };
const hide = (...f: string[]) => { h.feed = { data: [{ payload: { hiddenFields: f } }], error: null }; };

async function analysis(query = '') {
  const { GET } = await import('@/app/api/activities/analysis/route');
  const res = await GET(new Request(`http://x/api/activities/analysis?activityId=${ACT}${query}`));
  expect(res.status).toBe(200);
  return res.json();
}
type SegOut = { hr: number | null; maxHr: number | null; pace: number | null; kind: string };
const allSegs = (w: { segments: SegOut[]; reps: SegOut[]; strides: SegOut[] }) => [...w.segments, ...w.reps, ...w.strides];

beforeEach(() => { h.feed = { data: [], error: null }; h.runnerAllowsHr = true; h.similarReads = 0; });

type RepOut = SegOut & { target: number | null; targetLo: number | null; targetHi: number | null; onTarget: boolean | null };
type RowOut = { lo: number | null; hi: number | null; toLo: number | null; toHi: number | null; ok: number; slow: number; fast: number; paces: number[] };

describe('S1: the runner and staff see the verdict', () => {
  it.each([['owner', asOwner], ['staff', asStaff]])('%s: targets, on-target, hit and the similar search', async (_n, as) => {
    as();
    const b = await analysis();
    expect(b.verdictHidden).toBeUndefined();
    const reps = b.workout.reps as RepOut[];
    expect(reps.length).toBe(5);
    expect(reps.every((r) => r.target === 210 && r.onTarget === true)).toBe(true);
    expect(b.workout.hit).toBe(5);
    expect(b.workout.avgTarget).toBe(210);
    expect(h.similarReads).toBeGreaterThan(0);
  });
});

describe('S1: a teammate does not', () => {
  it('no target, on-target, hit, average target or plan-row grades; what was run stays', async () => {
    asTeammate();
    const b = await analysis();
    expectIosContract('activities.analysis', b);
    expect(b.verdictHidden).toBe(true);
    const w = b.workout as { reps: RepOut[]; segments: RepOut[]; strides: RepOut[]; hit: number; avgTarget: number | null; rows: RowOut[]; title: string; avgPace: number };
    for (const s of [...w.segments, ...w.reps, ...w.strides]) {
      expect([s.target, s.targetLo, s.targetHi, s.onTarget]).toEqual([null, null, null, null]);
    }
    expect(w.hit).toBe(0);
    expect(w.avgTarget).toBeNull();
    for (const r of w.rows) expect([r.lo, r.hi, r.toLo, r.toHi, r.ok, r.slow, r.fast]).toEqual([null, null, null, null, 0, 0, 0]);
    // What was run is untouched.
    expect(w.reps.map((r) => r.pace)).toEqual([210, 210, 210, 210, 210]);
    expect(w.reps.map((r) => r.hr)).toEqual([171, 172, 173, 174, 175]);
    expect(w.rows.some((r) => r.paces.length > 0)).toBe(true);
    expect(b.technique.length).toBe(5);
  });

  it('no similar sessions, and the search is not run', async () => {
    asTeammate();
    const b = await analysis();
    expect(b.similar).toEqual([]);
    expect(h.similarReads).toBe(0);
  });

  it('nothing in the JSON carries the target pace', async () => {
    asTeammate();
    const text = JSON.stringify(await analysis());
    expect(text).not.toMatch(/"(target|targetLo|targetHi|avgTarget|lo|hi)":210/);
    expect(text).not.toMatch(/"onTarget":(true|false)/);
  });
});

describe('S1: withoutVerdict', () => {
  const seg = { kind: 'rep' as const, step: 2, start: 0, seconds: 210, meters: 1000, pace: 212, hr: 170, maxHr: 178, gap: null, target: 210, targetLo: 205, targetHi: 215, onTarget: true, kms: [212] };
  const w: Workout = {
    title: '5×1000', set: { meters: 1000, count: 5, continuous: false }, recoveryMeters: 400, segments: [seg], reps: [seg], strides: [], hit: 1, avgPace: 212, avgTarget: 210, avgHr: 170, tolerance: 10,
    rows: [{ group: 'main', length: '1000', count: 1, lo: 205, hi: 215, toLo: 200, toHi: 210, note: null, paces: [212], meters: 1000, ok: 1, slow: 0, fast: 0 }],
  };

  it('strips the grade and keeps the run, without touching its input', () => {
    const out = withoutVerdict(w);
    expect(out.reps[0]).toEqual({ ...seg, target: null, targetLo: null, targetHi: null, onTarget: null });
    expect(out.rows[0]).toEqual({ ...w.rows[0], lo: null, hi: null, toLo: null, toHi: null, ok: 0, slow: 0, fast: 0 });
    expect([out.hit, out.avgTarget, out.avgPace, out.avgHr, out.tolerance, out.title]).toEqual([0, null, 212, 170, 10, '5×1000']);
    expect(w.reps[0].target).toBe(210);
    expect(w.hit).toBe(1);
  });
});
