import { beforeEach, describe, expect, it, vi } from 'vitest';

// The harness is the one of activityRunPageRoutesS5.test.ts. Synthetic data only.
const ACT = '00000000-0000-4000-8000-000000000c51';
const OWNER = 'owner-athlete';

type Call = { table: string; select: string; ops: string[]; inIds?: string[]; of?: string };
const h = vi.hoisted(() => ({
  caller: null as null | Record<string, unknown>,
  calls: [] as Array<{ table: string; select: string; ops: string[]; inIds?: string[]; of?: string }>,
  candidates: [] as Array<{ id: string; start_time: string }>,
  authCalls: 0,
  hidden: null as null | string[],
  /** The runs marked "רק אני"; null = the marks could not be read. */
  marked: [] as null | string[],
}));

vi.mock('@/lib/auth/self-or-staff', async (o) => ({
  ...(await o<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: vi.fn(async () => { h.authCalls++; return { denied: null, caller: h.caller }; }),
}));
vi.mock('@/lib/auth/pending-athletes', () => ({ isPendingAthlete: vi.fn(async () => false), seesPending: () => false }));
vi.mock('@/lib/athletes/test-accounts', async (o) => ({
  ...(await o<typeof import('@/lib/athletes/test-accounts')>()),
  hiddenFromCaller: vi.fn(async () => false),
}));
vi.mock('@/lib/athletes/hr-trace-privacy', async (o) => ({
  ...(await o<typeof import('@/lib/athletes/hr-trace-privacy')>()),
  readHrTracePublic: vi.fn(async () => true),
}));
vi.mock('@/lib/records/pace-privacy', () => ({ athleteHidesPace: vi.fn(async () => false) }));
const fetchAllRows = vi.hoisted(() => vi.fn(async () => []));
vi.mock('@/lib/supabase/paginate', () => ({ fetchAllRows }));
const readClubRecords = vi.hoisted(() => vi.fn());
vi.mock('@/lib/prs/club-records-store', () => ({ readClubRecords }));

// 2 km warm-up, 5 × (1000 m / 400 m jog), 1 km cool-down — a structured workout's laps.
const LAPS: Array<Record<string, unknown>> = [{ distance: 2000, duration: 600, averageHR: 135, maxHR: 142, intensityType: 'WARMUP', wktStepIndex: 0 }];
for (let i = 0; i < 5; i++) {
  LAPS.push({ distance: 1000, duration: 210, averageHR: 171, maxHR: 178, intensityType: 'ACTIVE', wktStepIndex: 2 });
  LAPS.push({ distance: 400, duration: 150, averageHR: 140, maxHR: 150, intensityType: 'RECOVERY', wktStepIndex: 3 });
}
LAPS.push({ distance: 1000, duration: 330, averageHR: 138, maxHR: 145, intensityType: 'COOLDOWN', wktStepIndex: 4 });
const STEPS = [
  { stepIndex: 0, intensity: 'WARMUP', distanceM: 2000 },
  { stepIndex: 1, iterations: 5 },
  { stepIndex: 2, intensity: 'INTERVAL', distanceM: 1000, repeatFrom: 1 },
  { stepIndex: 3, intensity: 'RECOVERY', distanceM: 400, repeatFrom: 1 },
  { stepIndex: 4, intensity: 'COOLDOWN', distanceM: 1000 },
];
const T: number[] = []; const D: number[] = []; const HR: number[] = [];
{
  let t = 0; let d = 0;
  for (const l of LAPS) for (let s = 0; s < (l.duration as number); s++) {
    t++; d += (l.distance as number) / (l.duration as number); T.push(t); D.push(d); HR.push(l.averageHR as number);
  }
}
vi.mock('@/lib/garmin/stream-store', () => ({ loadActivityStream: vi.fn(async () => ({ series: { t: T, d: D, hr: HR }, laps: LAPS })) }));

const ROW = { id: ACT, athlete_id: OWNER, max_hr: 190, start_time: '2026-11-19T06:00:00+00:00', distance: 10000, duration: 2730, average_pace: 273,
  start_lat: null, start_lng: null, laps: LAPS, executed_workout: { steps: STEPS } };

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const call: Call = { table, select: '', ops: [] };
      h.calls.push(call);
      const result = () => {
        if (table === 'feed_items' && call.select === 'activity_id, visibility') {
          return h.marked === null ? { data: null, error: { code: '57014', message: 'timeout' } } : { data: (call.inIds ?? []).map((id) => ({ activity_id: id, visibility: h.marked!.includes(id) ? 'private' : 'club' })), error: null };
        }
        if (table === 'feed_items' && call.of && call.of !== ACT) return h.hidden === null ? { data: null, error: { code: '57014', message: 'timeout' } } : { data: [{ payload: { hiddenFields: h.hidden } }], error: null };
        if (table !== 'athlete_activities') return { data: [], error: null };
        if (call.select === 'id, start_time') return { data: h.candidates, error: null };
        if (call.select === 'id, start_time, laps, executed_workout') {
          return { data: (call.inIds ?? []).map((id) => ({ id, start_time: h.candidates.find((c) => c.id === id)?.start_time, laps: LAPS, executed_workout: { steps: STEPS } })), error: null };
        }
        return { data: [], error: null };
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b: any = {
        select: (cols: string) => { call.select = cols; return b; },
        in: (_c: string, ids: string[]) => { call.ops.push('in'); call.inIds = ids; return b; },
        maybeSingle: async () => ({ data: table === 'athlete_activities' && call.select.startsWith('id, athlete_id') ? ROW : null, error: null }),
        then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, bad),
      };
      b.eq = (c: string, v: string) => { call.ops.push('eq'); if (c === 'activity_id') call.of = v; return b; };
      for (const m of ['or', 'neq', 'not', 'gte', 'lte', 'lt', 'limit', 'order', 'range', 'is']) b[m] = () => { call.ops.push(m); return b; };
      return b;
    },
  }),
}));

const { priorRecordRunId } = await import('@/lib/prs/prior-record');
const { GET } = await import('@/app/api/activities/analysis/route');

// GET /api/activities/analysis `prs`: the record beside a run goes by the details of the run it was set on.
const entry = (activityId: string | null) => ({ computedAt: 'x', athleteCount: 1, buckets: [{ key: '5k', label: '5K', meters: 5000, entries: [{ athleteId: OWNER, seconds: 1100, date: '2026-10-01', activityId }] }] });
const record = async () => (await (await GET(new Request(`http://x/api/activities/analysis?activityId=${ACT}`))).json()).prs['5k'];
const SHOWN = { seconds: 1100, date: '2026-10-01' };
const MATE = { athleteId: 'teammate', isStaff: false, isSuperUser: false };

beforeEach(() => { h.calls = []; h.caller = MATE; h.hidden = []; h.marked = []; readClubRecords.mockResolvedValue(entry('older')); });

describe('activities/analysis: the record beside a run', () => {
  it('nothing hidden on the run it is from: a teammate gets it, as before', async () => { expect(await record()).toEqual(SHOWN); });
  it('a stored pace on that run is ignored, and an unread hidden list no longer closes pace (31.12.2026): a teammate gets it', async () => {
    h.hidden = ['pace'];
    expect(await record()).toEqual(SHOWN);
    h.hidden = null;
    expect(await record()).toEqual(SHOWN);
  });
  it('the run it is from is marked "רק אני", or its mark was not read: none for a teammate, and no older one instead', async () => {
    const at = (activityId: string, seconds: number) => ({ date: '2026-09-01', seconds, activityId, activityName: null });
    readClubRecords.mockResolvedValue({ ...entry(ACT), breaks: { '5k': { [OWNER]: [at('oldest', 1200), at('older', 1150), at(ACT, 1100)] } } });
    expect(await record()).toEqual({ seconds: 1150, date: '2026-09-01' });
    for (const marked of [['older'], null]) { h.marked = marked; expect(await record()).toBeNull(); }
    readClubRecords.mockResolvedValue(entry('older'));
    for (const marked of [['older'], null]) { h.marked = marked; expect(await record()).toBeNull(); }
    h.marked = ['another'];
    expect(await record()).toEqual(SHOWN);
  });
  it('another detail is hidden: the record stays', async () => { h.hidden = ['heart_rate']; expect(await record()).toEqual(SHOWN); });
  it('a stated time has no run: nothing is read for it', async () => {
    readClubRecords.mockResolvedValue(entry(null));
    h.hidden = ['pace']; h.marked = null;
    expect(await record()).toEqual(SHOWN);
  });
  it('the runner and staff get it always', async () => {
    h.hidden = ['pace']; h.marked = ['older'];
    for (const c of [{ ...MATE, athleteId: OWNER }, { ...MATE, athleteId: 'coach', isStaff: true }]) { h.caller = c; expect(await record()).toEqual(SHOWN); }
  });
  it('this run is the record: the run it broke is the one asked about', () => {
    const at = (activityId: string, seconds: number) => ({ date: '2026-09-01', seconds, activityId, activityName: null });
    const snap = { ...entry(ACT), breaks: { '5k': { [OWNER]: [at('a1', 1200), at('a2', 1150), at(ACT, 1100)] } } } as never;
    expect(priorRecordRunId(snap, OWNER, '5k', ACT)).toBe('a2');
    expect(priorRecordRunId(snap, OWNER, '5k', 'other')).toBe(ACT);
    expect(priorRecordRunId(snap, 'nobody', '5k', ACT)).toBeNull();
    expect(priorRecordRunId(null, OWNER, '5k', ACT)).toBeNull();
  });
});
