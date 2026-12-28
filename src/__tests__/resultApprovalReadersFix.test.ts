import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { club, db, decide, FAST, fastRun, MATE, ME, NOW, OLD, run, state, turn } from './helpers/approval-db';

/** Repairs of the safety read of S3 (`club_result_approval`). */
let caller: Record<string, unknown> = {};
const year = vi.hoisted(() => ({ story: null as unknown }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db }));
vi.mock('@/lib/auth/self-or-staff', async (o) => ({ ...(await o<object>()), resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (job: () => void) => job() }));
vi.mock('@/lib/stories/access', () => ({ defaultAccessDeps: () => ({}), storyAccess: async () => ({ allowed: true, preview: false, tester: false, settings: {}, instance: null }) }));
vi.mock('@/lib/birthday-year/server', () => ({ legacyClosed: () => false, loadStory: async () => structuredClone(year.story) }));

import { getClubRecords, markClubRecordsStale } from '@/lib/prs/club-records-store';
import { postCardOnApproval } from '@/lib/prs/new-record-alert';
import { decide as decideAsAdmin } from '@/lib/result-approval/admin';
import { mayShowAsRecord, ownBreaks, publicYear, readContext } from '@/lib/result-approval/readers';
import type { YearStats } from '@/lib/birthday-year/stats';
import * as birthday from '@/app/api/birthday-year/route';
import * as stats from '@/app/api/athletes/[id]/stats/route';
import * as progress from '@/app/api/records/progress/route';
import * as runRecords from '@/app/api/athletes/[id]/records/run/[activityId]/route';

const COPY = '00000000-0000-4000-8000-000000000009';
const as = (athleteId: string) => { caller = { athleteId, role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false }; };
const req = (path: string) => new Request(`http://x/api/${path}`);
const recompute = async () => { await markClubRecordsStale(db); await getClubRecords(db); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
  club();
});
afterAll(() => { vi.useRealTimers(); });
const on = async () => { turn(true); await getClubRecords(db); fastRun(); };

it('the progress request that computes the table again already has the runner\'s new time', async () => {
  await on(); await markClubRecordsStale(db); as(ME);
  const p = await (await progress.GET(req('p?distance=10k'))).json();
  expect(p.breaks.at(-1).seconds).toBe(2300);
});

it.each(['waiting', 'rejected'])('%s: no "new record" for others at any place, nor on the run\'s copy', async (status) => {
  await on(); await recompute(); decide(FAST, status);
  const ctx = (await readContext(db, ME))!;
  // A time far outside the top 10: only the decision holds it back.
  const slow = { seconds: 9000, startAt: '2026-12-26T06:00:00', distanceM: 10250, durationSec: 2358 };
  expect(mayShowAsRecord(ctx, ME, '10k', { ...slow, activityId: FAST })).toBe(false);
  expect(mayShowAsRecord(ctx, ME, '10k', { ...slow, activityId: COPY })).toBe(false);
  expect(mayShowAsRecord(ctx, ME, '10k', { ...slow, activityId: COPY, startAt: '2026-12-20T06:00:00' })).toBe(true);
});

describe('the switch was not read', () => {
  const profile = async () => (await stats.GET(req('s'), { params: Promise.resolve({ id: ME }) })).text();
  it('and was never on: a teammate gets the very same answer', async () => {
    await getClubRecords(db); fastRun(); as(MATE);
    const before = await profile(); expect(before).toContain('2300');
    state.broken.add('feature_enablements');
    expect(await profile()).toBe(before);
    expect(await ownBreaks(db, ME)).toEqual({});
  });
  it('and was on: what waits stays hidden', async () => {
    await on(); await recompute(); as(MATE); state.broken.add('feature_enablements');
    expect(JSON.stringify(JSON.parse(await profile()).prs)).not.toContain('2300');
    expect(Object.keys(await ownBreaks(db, ME))).toEqual(['10k']);
  });
});

describe('the birthday story', () => {
  const HALF = '00000000-0000-4000-8000-000000000021';
  const half = { ...run(ME, HALF, 0, '2026-12-20'), distance: 21097, duration: 5000 };
  const get = async () => (await (await birthday.GET(req(`birthday-year?athleteId=${ME}`))).json()).story;
  beforeEach(() => {
    year.story = {
      athleteId: ME, name: 'r', birthday: '2026-12-27', config: { momentSeconds: 4990, momentTitle: 'the half', message: 'hi' },
      stats: { bests: [{ key: 'hm', seconds: 5000, date: '2026-12-20', activityId: HALF }], moment: { key: 'hm', activityId: HALF, seconds: 4990, route: null } },
    };
  });
  it('without a waiting run of the year has not its typed time and name either; the runner keeps all', async () => {
    await on(); state.t.athlete_activities.push(half);
    as(MATE); const seen = await get();
    expect(seen.config).toEqual({ momentSeconds: null, momentTitle: null, message: 'hi' });
    expect(JSON.stringify(seen)).not.toMatch(/4990|5000|the half/);
    as(ME); expect((await get()).config.momentTitle).toBe('the half');
  });
  it('switch off: as it was', async () => {
    await getClubRecords(db); state.t.athlete_activities.push(half);
    as(MATE); expect(await get()).toEqual(year.story);
  });
});

it('the year story knows a turned down run by its copy, and an approved one too', async () => {
  await on(); await recompute(); decide(FAST, 'rejected'); await recompute();
  state.t.athlete_activities.push({ ...run(ME, COPY, 2299, '2026-12-26'), start_time: '2026-12-26T06:00:20', source: 'strava' });
  const story = { bests: [{ key: '10k', seconds: 2299, date: '2026-12-26', activityId: COPY }], moment: null } as unknown as YearStats;
  // Turned down, and by now slower than ten others: only the real start tells that it is the same run.
  for (const a of state.t.athlete_activities.filter((r) => r.athlete_id !== ME)) a.duration = 2000;
  await recompute();
  expect((await publicYear(db, ME, story)).bests).toEqual([]);
  decide(FAST, 'approved'); await recompute();
  expect(await publicYear(db, ME, story)).toBe(story);
});

it('a copy of the run that stands in the table is public like it, before any decision was written', async () => {
  turn(true); fastRun(); turn(false);
  state.t.feature_enablements = state.t.feature_enablements.filter((r) => r.feature !== 'club_result_approval');
  await getClubRecords(db); turn(true);
  state.t.athlete_activities.push({ ...run(ME, COPY, 2299, '2026-12-26'), start_time: '2026-12-26T06:00:20', source: 'strava' });
  const story = { bests: [{ key: '10k', seconds: 2299, date: '2026-12-26', activityId: COPY }], moment: null } as unknown as YearStats;
  expect(await publicYear(db, ME, story)).toBe(story);
  state.t.athlete_activities.pop();
  expect((await publicYear(db, ME, story)).bests).toEqual([]); // the run was not read
});

describe('the card after an approval', () => {
  const lap = (sec: number) => Array.from({ length: 10 }, () => ({ distance: 1025, duration: sec, elapsedDuration: sec }));
  const cards = () => state.t.feed_items.map((f) => f.payload.buckets);
  beforeEach(() => {
    fastRun();
    Object.assign(state.t.athlete_activities.find((r) => r.id === FAST)!, { laps: lap(235) });
    Object.assign(state.t.athlete_activities.find((r) => r.id === OLD)!, { laps: lap(256) });
  });
  const d = { athleteId: ME, activityId: FAST };
  it('names every distance approved together, once, and only those that were records', async () => {
    expect(await postCardOnApproval(db, { ...d, bucket: ['hm', '10k', '5k'] })).toBe(true);
    expect(await postCardOnApproval(db, { ...d, bucket: ['5k', '10k'] })).toBe(false);
    expect(cards()).toEqual([['5k', '10k']]);
    expect(state.t.feed_items[0].body).toContain('2');
  });
  it('the card is off (as it is by default): the runs are not read', async () => {
    state.t.feature_enablements = state.t.feature_enablements.filter((r) => r.feature !== 'personal_record_feed'); state.read = [];
    expect(await postCardOnApproval(db, { ...d, bucket: '10k' })).toBe(false);
    expect(state.read).not.toContain('athlete_activities'); expect(cards()).toEqual([]);
  });
  it('one distance, as before; none, no card', async () => {
    expect(await postCardOnApproval(db, { ...d, bucket: [] })).toBe(false);
    expect(await postCardOnApproval(db, { ...d, bucket: '10k' })).toBe(true);
    expect(cards()).toEqual([['10k']]);
  });
  it.each([['approve', [['5k', '10k']]], ['reject', []]] as const)('%s of two distances of a run in one request: one card at most, with both', async (action, expected) => {
    const row = (bucket_key: string, seconds: number) => ({ id: `r-${bucket_key}`, table_key: 'records', bucket_key, athlete_id: ME, runner_name: null, result_key: `run:${FAST}`, activity_id: FAST, start_at: '2026-12-26T06:00:00', distance_m: 10250, duration_s: 2358,
      seconds, from_segment: false, status: 'waiting', origin: 'new', version: 1, waiting_since: NOW.toISOString(), decided_at: null, decided_by: null });
    state.t.result_approvals = [row('10k', 2293), row('5k', 1146)];
    const own = db as unknown as { rpc: (name: string, a: unknown) => Promise<unknown> }; const before = own.rpc;
    own.rpc = async () => { decide(FAST, action === 'approve' ? 'approved' : 'rejected'); return { data: 'ok', error: null }; };
    try {
      expect(await decideAsAdmin(db, { action, items: ['r-10k', 'r-5k'].map((id) => ({ id, version: 1 })), note: null, me: MATE })).toMatchObject({ ok: true });
    } finally { own.rpc = before; }
    expect(cards()).toEqual(expected);
  });
});

it('a best of the year inside a longer run is held by its laps; one the club table would not count, by its place', async () => {
  await on();
  const long = '00000000-0000-4000-8000-000000000022';
  const row = { ...run(ME, long, 0, '2026-12-19'), distance: 15000, duration: 3600, laps: Array.from({ length: 15 }, (_, i) => ({ distance: 1000, duration: i < 10 ? 229 : 262, elapsedDuration: i < 10 ? 229 : 262 })) as unknown };
  state.t.athlete_activities.push(row);
  const story = { bests: [{ key: '10k', seconds: 2290, date: '2026-12-19', activityId: long }], moment: null } as unknown as YearStats;
  expect((await publicYear(db, ME, story)).bests).toEqual([]);
  row.laps = null;
  expect((await publicYear(db, ME, story)).bests).toEqual([]);
});

describe('a run nobody is asked about: its runner stated a slower time, or hid the distance', () => {
  const state10k = (o: object) => { state.t.athlete_pr_overrides = [{ athlete_id: ME, bucket_key: '10k', seconds: null, achieved_on: null, note: null, hidden: false, ...o }]; };
  const seen = async () => {
    const p = await (await stats.GET(req('s'), { params: Promise.resolve({ id: ME }) })).json();
    const r = await (await runRecords.GET(req('r'), { params: Promise.resolve({ id: ME, activityId: FAST }) })).json();
    return JSON.stringify([p.prs, p.prHistory, p.prYearBests, r.records]);
  };
  const FASTER = new RegExp(`2300|${FAST}`);
  it.each([['stated', { seconds: 2500, achieved_on: '2026-03-01' }], ['hidden', { hidden: true }]])('%s: a teammate finds it in no history, year best or run page; the runner does', async (_what, o) => {
    await on(); state10k(o);
    for (const again of [false, true]) {
      if (again) await recompute();
      as(MATE); expect(await seen()).not.toMatch(FASTER);
      as(ME); expect(await seen()).toMatch(FASTER);
    }
    expect(state.t.result_approvals.filter((r) => r.activity_id === FAST)).toEqual([]);
    as(MATE); state.broken.add('result_approvals'); expect(await seen()).not.toMatch(FASTER);
  });
  it('approved before, too slow for a top 10, or the switch off: as it was', async () => {
    await on(); await recompute(); decide(FAST, 'approved'); await recompute(); state10k({ seconds: 2500, achieved_on: '2026-03-01' });
    as(MATE); expect(await seen()).toMatch(FASTER);
    state.t.result_approvals = state.t.result_approvals.filter((r) => r.activity_id !== FAST);
    expect(await seen()).not.toMatch(FASTER);
    state.t.feature_enablements = state.t.feature_enablements.filter((r) => r.feature !== 'club_result_approval');
    expect(await seen()).toMatch(FASTER);
    turn(true); state10k({ seconds: 2600, achieved_on: '2026-02-01' });
    Object.assign(state.t.athlete_activities.find((r) => r.id === FAST)!, run(ME, FAST, 2480, '2026-12-26'));
    expect(await seen()).toMatch(new RegExp(FAST));
  });
});
