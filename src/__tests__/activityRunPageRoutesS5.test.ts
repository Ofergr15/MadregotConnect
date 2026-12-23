import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * S5: /api/activities/stream + /api/activities/analysis.
 *  - one shared UUID_RE; a malformed id is 400 { code: 'bad_request' } before any auth or DB work;
 *  - Cache-Control `private, max-age=300` only for the runner or staff, else `private, max-age=0`;
 *  - analysis: records read off the stored club records table (no history walk), similar sessions
 *    as id/start_time first (ORDER BY before LIMIT) and laps only for those ids.
 * Real handlers; only I/O is mocked. Synthetic data only.
 */
const ACT = '00000000-0000-4000-8000-000000000c51';
const OWNER = 'owner-athlete';

type Call = { table: string; select: string; ops: string[]; inIds?: string[] };
const h = vi.hoisted(() => ({
  caller: null as null | Record<string, unknown>,
  calls: [] as Array<{ table: string; select: string; ops: string[]; inIds?: string[] }>,
  candidates: [] as Array<{ id: string; start_time: string }>,
  authCalls: 0,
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
      for (const m of ['or', 'eq', 'neq', 'not', 'gte', 'lte', 'lt', 'limit', 'order', 'range', 'is']) b[m] = () => { call.ops.push(m); return b; };
      return b;
    },
  }),
}));

const { UUID_RE } = await import('@/lib/activities/activity-id');
const { priorRecordFromSnapshot } = await import('@/lib/prs/prior-record');
const stream = await import('@/app/api/activities/stream/route');
const analysis = await import('@/app/api/activities/analysis/route');

const asOwner = () => { h.caller = { athleteId: OWNER, isStaff: false, isSuperUser: false }; };
const asStaff = () => { h.caller = { athleteId: 'coach', isStaff: true, isSuperUser: false }; };
const asTeammate = () => { h.caller = { athleteId: 'teammate', isStaff: false, isSuperUser: false }; };
const req = (path: string, id: string | null = ACT) => new Request(`http://x/api/activities/${path}${id == null ? '' : `?activityId=${encodeURIComponent(id)}`}`);

beforeEach(() => {
  h.calls = []; h.candidates = []; h.authCalls = 0;
  fetchAllRows.mockClear();
  readClubRecords.mockReset();
  readClubRecords.mockResolvedValue(null);
  asOwner();
});

describe('shared UUID_RE → 400 bad_request', () => {
  it('accepts a canonical uuid only', () => {
    expect(UUID_RE.test(ACT)).toBe(true);
    expect(UUID_RE.test('-'.repeat(36))).toBe(false);
    expect(UUID_RE.test('0000000000000000000000000000000000ab')).toBe(false);
    expect(UUID_RE.test(`${ACT}x`)).toBe(false);
  });
  it.each([['stream', stream.GET], ['analysis', analysis.GET]])('%s: missing or malformed id is 400 { code: bad_request }, before auth', async (path, GET) => {
    for (const id of [null, '', '-'.repeat(36), 'not-a-uuid']) {
      const res = await GET(req(path, id));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'activityId (uuid) required', code: 'bad_request' });
    }
    expect(h.authCalls).toBe(0);
    expect(h.calls).toHaveLength(0);
  });
});

describe('Cache-Control: max-age=300 only for the runner or staff', () => {
  it.each([
    ['owner', asOwner, 'private, max-age=300'],
    ['staff', asStaff, 'private, max-age=300'],
    ['teammate', asTeammate, 'private, max-age=0'],
  ])('%s', async (_n, as, expected) => {
    as();
    const s = await stream.GET(req('stream'));
    expect(s.status).toBe(200);
    expect(s.headers.get('cache-control')).toBe(expected);
    const a = await analysis.GET(req('analysis'));
    expect(a.status).toBe(200);
    expect(a.headers.get('cache-control')).toBe(expected);
  });
});

describe('analysis: records from the club records cache', () => {
  it('reads the stored table, never walks the runner\'s history', async () => {
    readClubRecords.mockResolvedValue({ computedAt: 'x', athleteCount: 1, buckets: [
      { key: '5k', label: '5K', meters: 5000, entries: [{ athleteId: OWNER, seconds: 1100, date: '2026-10-01T07:00:00', activityId: 'older' }] },
      { key: '10k', label: '10K', meters: 10000, entries: [{ athleteId: 'someone-else', seconds: 2400, date: '2026-10-01', activityId: 'x' }] },
    ] });
    const body = await (await analysis.GET(req('analysis'))).json();
    expect(readClubRecords).toHaveBeenCalledTimes(1);
    expect(fetchAllRows).not.toHaveBeenCalled();
    expect(body.prs['5k']).toEqual({ seconds: 1100, date: '2026-10-01' });
    expect(body.prs).not.toHaveProperty('10k'); // a 10.0 km run holds no 10K effort to compare
  });
  it('no snapshot → no records, still 200', async () => {
    const res = await analysis.GET(req('analysis'));
    expect(res.status).toBe(200);
    expect((await res.json()).prs).toEqual({ '5k': null });
  });
});

describe('priorRecordFromSnapshot', () => {
  const snap = {
    buckets: [{ key: '5k', label: '5K', meters: 5000, entries: [{ athleteId: OWNER, seconds: 1100, date: '2026-11-19', activityId: ACT }] }],
    breaks: { '5k': { [OWNER]: [
      { date: '2026-08-01', seconds: 1200, activityId: 'a1', activityName: null },
      { date: '2026-10-01', seconds: 1150, activityId: 'a2', activityName: null },
      { date: '2026-11-19', seconds: 1100, activityId: ACT, activityName: null },
    ] } },
  } as never;
  it('this run is the record → the break it broke', () => {
    expect(priorRecordFromSnapshot(snap, OWNER, '5k', ACT)).toEqual({ seconds: 1150, date: '2026-10-01' });
  });
  it('another run is the record → that record', () => {
    expect(priorRecordFromSnapshot(snap, OWNER, '5k', 'other')).toEqual({ seconds: 1100, date: '2026-11-19' });
  });
  it('first ever record, no entry, no snapshot → null', () => {
    const first = { buckets: [{ key: '5k', label: '', meters: 5000, entries: [{ athleteId: OWNER, seconds: 1200, date: null, activityId: 'a1' }] }], breaks: { '5k': { [OWNER]: [{ date: '2026-08-01', seconds: 1200, activityId: 'a1', activityName: null }] } } } as never;
    expect(priorRecordFromSnapshot(first, OWNER, '5k', 'a1')).toBeNull();
    expect(priorRecordFromSnapshot(snap, 'nobody', '5k', ACT)).toBeNull();
    expect(priorRecordFromSnapshot(null, OWNER, '5k', ACT)).toBeNull();
  });
});

describe('analysis: similar sessions — id/start_time first, order before limit, laps for those ids only', () => {
  it('candidate query is narrow and ordered before its limit; laps read only for the candidates', async () => {
    h.candidates = Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, start_time: `2026-11-${String(18 - i).padStart(2, '0')}T06:00:00` }));
    const body = await (await analysis.GET(req('analysis'))).json();
    const cand = h.calls.filter((c) => c.table === 'athlete_activities' && c.select === 'id, start_time');
    expect(cand).toHaveLength(1);
    const ops = cand[0].ops;
    expect(ops).toContain('order');
    expect(ops).toContain('limit');
    expect(ops.indexOf('order')).toBeLessThan(ops.indexOf('limit'));
    const lapReads = h.calls.filter((c) => c.select === 'id, start_time, laps, executed_workout');
    expect(lapReads.length).toBeGreaterThan(0);
    for (const r of lapReads) {
      expect(r.ops).toContain('in');
      for (const id of r.inIds ?? []) expect(h.candidates.map((c) => c.id)).toContain(id);
    }
    // The four most recent matches, oldest first.
    expect(body.similar.map((s: { id: string }) => s.id)).toEqual(['p3', 'p2', 'p1', 'p0']);
  });
  it('no candidates → no laps read at all', async () => {
    await analysis.GET(req('analysis'));
    expect(h.calls.filter((c) => c.select === 'id, start_time, laps, executed_workout')).toHaveLength(0);
  });
});

// ROLE-AUDIT S1 / role sweep M10 (22.12): the similar sessions are the runner's and staff's only, as iOS masks
// them (fab22ae79 RunPrivateScope) and as /api/activities/similar answers. A teammate gets [] and no search runs.
describe('analysis: similar sessions — runner and staff only (ROLE-AUDIT S1)', () => {
  const seedCandidates = () => {
    h.candidates = Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, start_time: `2026-11-${String(18 - i).padStart(2, '0')}T06:00:00` }));
  };
  const lapReads = () => h.calls.filter((c) => c.select === 'id, start_time, laps, executed_workout');
  const candidateReads = () => h.calls.filter((c) => c.table === 'athlete_activities' && c.select === 'id, start_time');

  it('denied: a teammate gets similar [] and the runner\'s history is never searched', async () => {
    seedCandidates(); asTeammate();
    const res = await analysis.GET(req('analysis'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.similar).toEqual([]);
    expect(candidateReads()).toHaveLength(0);
    expect(lapReads()).toHaveLength(0);
    // Only `similar` is masked (the same scope as iOS): the workout itself still goes out.
    expect(body.workout).not.toBeNull();
  });
  it.each([['the runner', asOwner], ['staff', asStaff]])('allowed: %s keeps the similar sessions', async (_n, as) => {
    seedCandidates(); as();
    const body = await (await analysis.GET(req('analysis'))).json();
    expect(body.similar.map((s: { id: string }) => s.id)).toEqual(['p3', 'p2', 'p1', 'p0']);
  });
});
