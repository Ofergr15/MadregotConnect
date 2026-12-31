import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectIosContract } from './helpers/ios-contract';

/**
 * 01.12 (native run detail mask): the explicit `paceHidden` flag and the reps' target on
 * details / stream, through the real handlers, against the iOS contract. Same fakes as
 * hiddenStatsDetailsStream.test.ts, plus a rep target so its masking is visible.
 *
 * Hidden stats (share sheet "פרטים מוסתרים", feed_items.payload.hiddenFields) on the run
 * detail and trace routes, through the real handlers. Owner-approved scope 2026-11-21:
 * pace / heart rate / calories withheld from members who are not the runner and not
 * staff; the runner and staff keep everything; distance and time totals stay; the HR
 * trace consent rule and the pending-runner 404 are unchanged; a failed hidden-fields read
 * hides everything. Synthetic ids and rows only.
 */
const ACT = '00000000-0000-4000-8000-0000000000a1';
const OWNER = 'owner-athlete';

const h = vi.hoisted(() => ({
  caller: null as null | Record<string, unknown>,
  feed: { data: [] as unknown[], error: null as unknown },
  pending: false,
  runnerAllowsHr: false,
}));

vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  resolveVerifiedCaller: vi.fn(async () => ({ denied: null, caller: h.caller })),
}));
vi.mock('@/lib/auth/pending-athletes', () => ({ isPendingAthlete: vi.fn(async () => h.pending), seesPending: () => false }));
vi.mock('@/lib/athletes/hr-trace-privacy', async (orig) => ({
  ...(await orig<typeof import('@/lib/athletes/hr-trace-privacy')>()),
  readHrTracePublic: vi.fn(async () => h.runnerAllowsHr),
}));
const t = Array.from({ length: 1500 }, (_, i) => i);
vi.mock('@/lib/garmin/stream-store', () => ({
  loadActivityStream: vi.fn(async () => ({
    series: { t, d: t.map((s) => s * 3.3), v: t.map(() => 330), hr: t.map(() => 150), cad: t.map(() => 176) },
    laps: [{ distance: 2500, duration: 760, averagePace: 304, averageHR: 148 }, { distance: 2450, duration: 740, averagePace: 302, averageHR: 152 }],
  })),
}));
vi.mock('@/lib/activities/rep-target', () => ({ repTarget: () => ({ pace: 202, min: 200, max: 205, meters: 400, reps: 6 }) }));
vi.mock('@/lib/activities/quality-name', () => ({ qualityNames: vi.fn(async () => new Map()) }));
vi.mock('@/lib/plans/match-athlete-activities', () => ({ groupNumberForAthlete: vi.fn(async () => 1) }));

const ROW = {
  id: ACT, athlete_id: OWNER, source: 'strava', activity_name: 'Easy', activity_type: 'running',
  start_time: '2026-11-19T06:00:00+00:00', distance: 5000, duration: 1500, moving_duration: 1500,
  average_pace: 300, average_hr: 151, max_hr: 172, calories: 410, gps_points: [], laps: [], has_polyline: false,
  splits: [{ distance: 1000, duration: 300, averageHR: 150 }, { distance: 1000, duration: 302, averageHR: 152 }],
  athletes: { name: 'Owner', avatar_url: null }, shoes: null, elapsed_duration: 1500,
};
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      const b: any = {
        select: () => b, eq: () => b, or: () => b, gte: () => b, lte: () => b, in: () => b, limit: () => b, order: () => b,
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

async function details() {
  const { GET } = await import('@/app/api/activities/details/route');
  const res = await GET(new Request(`http://x/api/activities/details?activityId=${ACT}`));
  return { status: res.status, body: await res.json() };
}
async function stream() {
  const { GET } = await import('@/app/api/activities/stream/route');
  const res = await GET(new Request(`http://x/api/activities/stream?activityId=${ACT}`));
  return { status: res.status, body: await res.json(), cache: res.headers.get('cache-control') };
}

beforeEach(() => { h.feed = { data: [], error: null }; h.pending = false; h.runnerAllowsHr = false; });

describe('run detail mask — activities/details', () => {
  it('teammate, a stored pace entry is ignored (31.12.2026): no paceHidden, average/split pace and the reps\' target ship; the body fits the contract', async () => {
    asTeammate(); hide('pace');
    const { status, body } = await details();
    expect(status).toBe(200);
    expectIosContract('activities.details', body);
    expect(body.paceHidden).toBeUndefined();
    expect(body.repTarget).not.toBeNull();
    expect(body.activity.average_pace).toBe(300);
    expect(body.splits.every((s: { averagePace: unknown; duration: unknown }) => s.averagePace != null && s.duration != null)).toBe(true);
    expect(body.activity).toMatchObject({ distance: 5000, moving_duration: 1500 });
  });
  it.each([['owner', asOwner], ['staff', asStaff]])('%s: no paceHidden, pace and the reps\' target kept', async (_n, as) => {
    as(); hide('pace');
    const { body } = await details();
    expectIosContract('activities.details', body);
    expect(body.paceHidden).toBeUndefined();
    expect(body.repTarget).toEqual({ pace: 202, min: 200, max: 205, meters: 400, reps: 6 });
    expect(body.activity.average_pace).toBe(300);
  });
  it('teammate, only heart rate hidden: no paceHidden, target kept', async () => {
    asTeammate(); hide('heart_rate');
    const { body } = await details();
    expect(body.paceHidden).toBeUndefined();
    expect(body.repTarget).not.toBeNull();
  });
  it('teammate, hidden-fields read fails: pace is not a masked stat any more, so no paceHidden', async () => {
    asTeammate(); h.feed = { data: null as never, error: { message: 'boom' } };
    expect((await details()).body.paceHidden).toBeUndefined();
  });
});

describe('run detail mask — activities/stream', () => {
  it('teammate, a stored pace entry is ignored (31.12.2026): no paceHidden, time axis and pace ship; fits the contract', async () => {
    asTeammate(); hide('pace');
    const { body } = await stream();
    expectIosContract('activities.stream', body);
    expect(body.paceHidden).toBeUndefined();
    expect(body.stream.t.length).toBeGreaterThan(0);
    expect(body.stream.pace.some((p: unknown) => p != null)).toBe(true);
    expect(body.kmSplits.every((k: { pace: unknown }) => k.pace != null)).toBe(true);
  });
  it.each([['owner', asOwner], ['staff', asStaff]])('%s: no paceHidden, the pace line stays', async (_n, as) => {
    as(); hide('pace');
    const { body } = await stream();
    expectIosContract('activities.stream', body);
    expect(body.paceHidden).toBeUndefined();
    expect(body.stream.pace.some((p: unknown) => p != null)).toBe(true);
  });
});
