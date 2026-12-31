import { beforeEach, describe, expect, it, vi } from 'vitest';

// The harness is the one of analysisPriorRecordPace.test.ts. Synthetic data only.
const ACT = '00000000-0000-4000-8000-000000000c51';
const OWNER = 'owner-athlete';

type Call = { table: string; select: string; ops: string[]; inIds?: string[]; of?: string };
const h = vi.hoisted(() => ({
  caller: null as null | Record<string, unknown>,
  calls: [] as Array<{ table: string; select: string; ops: string[]; inIds?: string[]; of?: string }>,
  candidates: [] as Array<{ id: string; start_time: string }>,
  authCalls: 0,
  hidden: null as null | string[],
  hidesPace: false,
  /** The runs marked "רק אני"; null = not read. */
  marked: [] as null | string[],
  type: 'running',
  stated: [] as Array<Record<string, unknown>>,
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
vi.mock('@/lib/records/pace-privacy', () => ({ athleteHidesPace: vi.fn(async () => h.hidesPace) }));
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

const ROW = { id: ACT, athlete_id: OWNER, get activity_type() { return h.type; }, max_hr: 190, start_time: '2026-11-19T06:00:00+00:00', distance: 10000, duration: 2730, average_pace: 273,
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
        if (table === 'athlete_pr_overrides') return { data: h.stated, error: null };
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

const { GET } = await import('@/app/api/activities/analysis/route');

// GET /api/activities/analysis?include=record_line (question 29): the records this run set.
const at = (activityId: string, seconds: number) => ({ date: '2026-09-01', seconds, activityId, activityName: null });
const table = (list = [at('older', 1200), at(ACT, 1100)]) => ({
  computedAt: '2026-11-25T00:00:00.000Z', athleteCount: 1,
  buckets: [{ key: '5k', label: '5K', meters: 5000, entries: [] }], breaks: { '5k': { [OWNER]: list } },
});
const ask = async (include = '&include=record_line') => {
  const r = await GET(new Request(`http://x/api/activities/analysis?activityId=${ACT}${include}`));
  return { body: await r.json(), cache: r.headers.get('cache-control') };
};
const ME = { athleteId: OWNER, isStaff: false, isSuperUser: false };
const MATE = { ...ME, athleteId: 'teammate' };
const BARE = [{ bucket: '5k', seconds: 1100, current: true }];
const IS = [{ ...BARE[0], previous: { seconds: 1200 } }];

beforeEach(() => { h.calls = []; h.caller = ME; h.hidden = []; h.hidesPace = false; h.marked = []; h.stated = []; h.type = 'running'; readClubRecords.mockReset(); readClubRecords.mockResolvedValue(table()); });

describe('activities/analysis: the record line', () => {
  it('not asked: no field, and nothing more is read', async () => {
    const { body } = await ask('');
    expect('recordLine' in body).toBe(false);
    expect(h.calls.some((c) => c.table === 'athlete_pr_exclusions')).toBe(false);
  });
  it('asked: the runner, staff and a teammate get it, off one read of the table', async () => {
    for (const c of [ME, { ...MATE, isStaff: true }, MATE]) {
      h.caller = c; readClubRecords.mockClear();
      expect((await ask()).body.recordLine).toEqual(IS);
      expect(readClubRecords).toHaveBeenCalledTimes(1);
    }
    expect(fetchAllRows).not.toHaveBeenCalled();
  });
  it('beaten since: said as it was', async () => {
    readClubRecords.mockResolvedValue(table([at(ACT, 1100), at('later', 1050)]));
    expect((await ask()).body.recordLine).toEqual([{ ...BARE[0], current: false }]);
  });

  describe('the record before it', () => {
    const three = () => table([at('oldest', 1300), at('older', 1200), at(ACT, 1100)]);
    const line = async () => (await ask()).body.recordLine;
    it('its time alone: no day and no run', async () => {
      h.caller = MATE;
      const { body } = await ask();
      expect(body.recordLine).toEqual(IS);
      expect(JSON.stringify(body.recordLine)).not.toMatch(/older|2026/);
    });
    it('that run is marked "רק אני", or the mark was not read: a teammate gets the line without it, and no older one (a stored pace or an unread hidden list no longer counts)', async () => {
      readClubRecords.mockResolvedValue(three());
      h.caller = MATE;
      expect(await line()).toEqual(IS);
      for (const [hidden, marked] of [[[], ['older']], [[], null]] as Array<[string[] | null, string[] | null]>) {
        h.hidden = hidden; h.marked = marked;
        expect(await line()).toEqual(BARE);
      }
      h.hidden = ['heart_rate']; h.marked = ['oldest'];
      expect(await line()).toEqual(IS);
      for (const hidden of [['pace'], null] as Array<string[] | null>) { h.hidden = hidden; h.marked = []; expect(await line()).toEqual(IS); }
    });
    it('the runner and staff get it, and nothing is read for it', async () => {
      h.hidden = ['pace']; h.marked = ['older'];
      for (const c of [ME, { ...MATE, isStaff: true }]) {
        h.caller = c; h.calls = [];
        expect(await line()).toEqual(IS);
        expect(h.calls.filter((q) => q.table === 'feed_items' && (q.of === 'older' || q.inIds?.includes('older')))).toEqual([]);
      }
    });
    it('the first at this distance: none', async () => {
      readClubRecords.mockResolvedValue(table([at(ACT, 1100)]));
      expect(await line()).toEqual(BARE);
    });
    it('a time stated by hand at this distance: none', async () => {
      h.stated = [{ bucket_key: '5k', seconds: 1090, achieved_on: '2026-11-19', note: null, hidden: false }];
      expect(await line()).toEqual([{ bucket: '5k', seconds: 1090, current: true }]);
    });
  });
  it('a runner who hides pace: a teammate gets nothing, the runner and staff do', async () => {
    h.hidesPace = true; h.caller = MATE;
    expect((await ask()).body.recordLine).toEqual([]);
    h.caller = ME;
    expect((await ask()).body.recordLine).toEqual(IS);
  });
  it('a treadmill run: none', async () => { h.type = 'treadmill_running'; expect((await ask()).body.recordLine).toEqual([]); });
  it('the table could not be read: no field, and the rest of the page as before', async () => {
    readClubRecords.mockRejectedValue(new Error('x'));
    const { body } = await ask();
    expect('recordLine' in body).toBe(false);
    expect(body.efforts.length).toBeGreaterThan(0);
  });
  it('an answer that names a record is not kept: it may be corrected the next minute', async () => {
    expect((await ask()).cache).not.toContain('max-age=300');
  });
});
