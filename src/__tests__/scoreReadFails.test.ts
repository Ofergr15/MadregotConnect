// `score_one_truth` and a read that fails: every read of every screen fails once, alone. The run keeps its score or has none that time,
// never another one; no other lane is written; the next read is right. With the switch off each failure is answered as before it.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import * as g from './helpers/graded-run';
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 120_000 });
type Query = { table: string; op: string; columns?: string; filters: string[] };
const reads = vi.hoisted(() => ({ seen: [] as string[], count: new Map<string, number>(), fail: null as string | null, all: null as RegExp | null }));
vi.mock('./helpers/memory-db', async (o) => {
  const real = await o<typeof import('./helpers/memory-db')>();
  const fail = (q: Query) => {
    if (q.op !== 'select') return null;
    const name = `${q.table}(${q.table === 'feature_enablements' ? q.filters.join() : q.columns?.replace(/\s+/g, '')})`, n = (reads.count.get(name) ?? 0) + 1;
    reads.count.set(name, n);
    reads.seen.push(`${name}#${n}`);
    return reads.fail === `${name}#${n}` || reads.all?.test(name) ? { code: '57014', message: 'canceling statement due to statement timeout' } : null;
  };
  return { ...real, createMemoryDb: (x: Parameters<typeof real.createMemoryDb>[0]) => real.createMemoryDb({ ...x, fail }) };
});
const asked = vi.hoisted(() => ({ n: 0 }));
vi.mock('@/lib/push', async (o) => ({ ...(await o<object>()), notifyAthlete: async () => { asked.n += 1; } }));
vi.mock('@/lib/plan-execution/grade-dates', () => ({ DAY_LATE_FROM: null, MAIN_PARTS_FROM: '2026-12-27', NO_WARMUP_FROM: '2026-12-27', ONE_TRUTH_FROM: '2026-12-27' }));
vi.mock('@/lib/supabase/server', async () => (await import('./helpers/graded-run')).dbMock);
vi.mock('@/lib/auth/self-or-staff', async (o) => {
  const mock = await (await import('./helpers/graded-run')).authMock(o as never), asked = () => mock.resolveVerifiedCaller();
  return { ...mock, requireCallerForAthlete: asked, requireSelfOrTraineeAccess: asked, requireStaffCaller: asked };
});
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-04T09:00:00+02:00') }); vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { g.reset(); Object.assign(reads, { fail: null, all: null }); });
const { km, times, workout, ran, set, byStep, byKm, plan, run, tables, ME, PACKS } = g;

const TUE = '2026-12-29';
const on = (feature: string) => tables().feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled: true, set_at: '2026-12-20T09:00:00Z' });
const REPS = (p: number | [number, number]) => [km('warmup', 2, [330, 350]), times(6, km('interval', 1, p), km('recovery', 0.4)), km('cooldown', 2, [330, 350])];
const six = (sec: number) => set(6, ran(1, sec), ran(0.4, 410));
const reps = () => plan([workout(2, 'אינטרוולים 6×1000', REPS([230, 236]), { distanceMinKm: 12.4 })]);
/** Each puts its rows and gives the run that is asked about. */
const RUNS: Record<string, () => string> = {
  "the phone's copy, with the match on it": () => { reps(); const phone = run(`${TUE}T06:10`, byKm([ran(12.4, 293)]), { source: 'strava' }); run(`${TUE}T06:11`, byStep([ran(2, 338), ...six(233), ran(2, 342)])); return phone; },
  "the watch's recording, with the match on the copy": () => { reps(); run(`${TUE}T06:10`, byKm([ran(12.4, 293)]), { source: 'strava' }); return run(`${TUE}T06:11`, byStep([ran(2, 338), ...six(233), ran(2, 342)])); },
  'marked present with pack 3, a band of its own': () => {
    g.reset({ group_id: PACKS[1] });
    plan(Object.fromEntries([230, 245, 260].map((p, i) => [`group${i + 1}`, { workouts: [workout(2, 'אימון', REPS(p), { distanceMinKm: 12.4 })] }])));
    tables().pack_attendance.push({ athlete_id: ME, session_date: TUE, pack_id: PACKS[2], status: 'present', source: 'leader' });
    on('pace_band_setting'); tables().pace_band_settings.push({ scope: 'club', scope_key: 'club', sec_per_km: 3 });
    return run(`${TUE}T06:10`, byStep([ran(2, 338), ...six(266), ran(2, 342)]));
  },
  'recorded in pieces': () => {
    on('athlete_workout_pieces'); reps();
    run(`${TUE}T05:55`, byKm([ran(2, 338)]));
    return run(`${TUE}T06:10`, byStep([...six(233), ran(2, 342)]));
  },
  'a warm-up saved on its own': () => { reps(); const warm = run(`${TUE}T05:55`, byKm([ran(2, 338)])); run(`${TUE}T06:10`, byStep([...six(233), ran(2, 342)])); return warm; },
  'a week of their own': () => { reps(); plan([workout(2, 'שלי', [km('active', 12, [290, 300])])], { athlete_id: ME }); return run(`${TUE}T06:10`, byKm([ran(12, 280)])); },
};
const SCREENS: Record<string, (id: string) => Promise<unknown>> = {
  feed: g.feedOf,
  'run page': async (id) => { const r = await g.pageOf(id); if (r.error) throw new Error(r.error); return r.verdict; },
  'opened run': g.openedOf,
  'many runs': g.manyOf,
  'academy week': async (id) => (await g.academyWeek()).workouts.find((w) => w.actual?.id === id)?.execution,
  push: async (id) => (await import('@/lib/plan-execution/run-page-score')).runPageScore(g.dbMock.createServerClient() as never, id),
};
/** What the screen says, "failed" when it answers an error. */
async function ask(screen: string, id: string, fail: string | null = null): Promise<string> {
  Object.assign(reads, { seen: [], count: new Map(), fail });
  try {
    const v = await SCREENS[screen](id) as { score?: number | null; percent?: number | null; direction?: string } | null | undefined;
    const score = v?.score ?? v?.percent;
    return score == null ? 'no score' : `${score} ${v?.direction ?? ''}`.trim();
  } catch { return 'failed'; } finally { reads.fail = null; }
}
const lanes = () => JSON.stringify(tables().activity_plan_matches.map((m) => [m.resolved_lane ?? null, m.lane_source ?? null]));
/** Every read of every screen failing alone: "screen | the read" → [the right answer, what was said instead, the lanes stored then, the next answer]. */
async function everyRead(put: () => string, oneTruth: boolean) {
  const id = put();
  await g.sync();
  if (oneTruth) on('score_one_truth');
  const out: Array<{ at: string; right: string; said: string; lane: boolean; next: string }> = [];
  for (const screen of Object.keys(SCREENS)) {
    const before = lanes(), stored = tables().activity_plan_matches.map((m) => ({ ...m }));
    await ask(screen, id);
    const right = await ask(screen, id), after = lanes();
    for (const read of [...new Set(reads.seen)].sort()) {
      tables().activity_plan_matches.forEach((m, i) => Object.assign(m, { resolved_lane: null, lane_source: null }, stored[i]));
      const said = await ask(screen, id, read);
      const lane = [before, after].includes(lanes());
      out.push({ at: `${screen} | ${read}`, right, said, lane, next: await ask(screen, id) });
    }
  }
  return out;
}

/** Not read, there is no week to show; so it was before `score_one_truth` too (the next test has them as "failed" with the switch off). */
const OF_THE_WEEK = /^(athletes\(id,name|athletes\(id,is_test_account|groups\(id,pace_profile|athlete_pack_history\(|weekly_plans\(id,(athlete_id,)?week_start_date|athlete_activities\(id,athlete_id,start_time,distance,duration,moving_duration,average_pace,activity_type,source,(garmin_workout_id,)?laps|activity_plan_matches\(athlete_id,weekly_plan_id).*#1$/;
const CLOSED: Record<string, number> = {
  "the phone's copy, with the match on it": 5, "the watch's recording, with the match on the copy": 5, 'marked present with pack 3, a band of its own': 7,
  'recorded in pieces': 5, 'a warm-up saved on its own': 5, 'a week of their own': 4,
};
describe('with the switch on', () => {
  it.each(Object.keys(RUNS))('%s: never another score', async (name) => {
    const all = await everyRead(RUNS[name], true);
    expect(all.length).toBeGreaterThan(60);
    // No badge, no number in the push, and a week or a list that opens without that score: the last two say that it was not read.
    const quiet = (at: string) => /^(feed|push|many runs|academy week) /.test(at);
    expect(all.filter((r) => !(r.said === r.right || r.said === 'failed' || (quiet(r.at) && r.said === 'no score')))).toEqual([]);
    expect(all.filter((r) => !r.lane)).toEqual([]);
    expect(all.filter((r) => r.next !== r.right)).toEqual([]);
    // The academy's week closes for its own reads alone: who is in it, the plans, the runs, the matches.
    const closed = all.filter((r) => /^academy week /.test(r.at) && r.said === 'failed').map((r) => r.at.replace('academy week | ', ''));
    expect(closed.length).toBe(CLOSED[name]);
    expect(closed.filter((read) => !OF_THE_WEEK.test(read))).toEqual([]);
  });
});
/** What a failed read is taken for today, by screen: "right -> said", and by how many of the reads. */
const TODAY: Record<string, Record<string, number>> = {
  "the phone's copy, with the match on it": { 'feed: 32 mixed -> no score': 7, 'push: 32 mixed -> no score': 8 },
  "the watch's recording, with the match on the copy": { 'feed: 100 on_target -> no score': 7, 'many runs: 100 on_target -> no score': 2, 'opened run: 100 on_target -> no score': 2, 'push: 100 on_target -> no score': 8 },
  'marked present with pack 3, a band of its own': { 'academy week: 48 too_slow -> 81 too_slow': 1, 'feed: 83 too_slow -> 100 on_target': 1, 'feed: 83 too_slow -> 48 too_slow': 3, 'feed: 83 too_slow -> 66 too_slow': 2, 'feed: 83 too_slow -> no score': 7, 'push: 83 too_slow -> 100 on_target': 1, 'push: 83 too_slow -> 66 too_slow': 2, 'push: 83 too_slow -> no score': 8, 'run page: 83 too_slow -> 100 on_target': 1, 'run page: 83 too_slow -> 66 too_slow': 2 },
  'recorded in pieces': { 'academy week: 100 on_target -> 38 mixed': 1, 'feed: 100 on_target -> 38 mixed': 3, 'feed: 100 on_target -> no score': 7, 'many runs: 100 on_target -> 38 mixed': 3, 'opened run: 100 on_target -> 38 mixed': 4, 'push: 100 on_target -> no score': 11, 'run page: 100 on_target -> 38 mixed': 3 },
  'a warm-up saved on its own': { 'feed: no score -> 0 incomplete': 1 },
  'a week of their own': { 'feed: 100 on_target -> no score': 6 },
};
describe('with the switch off', () => {
  it.each(Object.keys(RUNS))('%s: each failure is answered as before', async (name) => {
    const all = await everyRead(RUNS[name], false), other: Record<string, number> = {};
    for (const r of all) if (r.said !== r.right && r.said !== 'failed') { const k = `${r.at.split(' |')[0]}: ${r.right} -> ${r.said}`; other[k] = (other[k] ?? 0) + 1; }
    expect(other).toEqual(TODAY[name]);
    const closed = all.filter((r) => /^academy week /.test(r.at) && r.said === 'failed').map((r) => r.at.replace('academy week | ', ''));
    expect([...new Set(closed)].filter((read) => !OF_THE_WEEK.test(read))).toEqual([]);
    expect(closed.length).toBe(CLOSED[name]);
    expect(all.filter((r) => r.next !== r.right)).toEqual([]);
  });
});

describe('beside it', () => {
  /** Read for the score alone, by every screen. */
  const STEPS = /^athlete_activities\(id,executed_workout\)/;
  const SCORE = /"(score|value)":100\b/;
  const COPIES = /^athlete_activities\(id,athlete_id,start_time,distance,duration,source\)/;
  it('a run from before the switch keeps its badge on a page where a read failed for one it covers', async () => {
    plan([workout(2, 'אימון', [km('active', 12, [290, 300])])], { week_start_date: '2026-12-20' }); reps();
    const old = run('2026-12-22T06:10', byKm([ran(12, 295)])), now = run(`${TUE}T06:10`, byStep([ran(2, 338), ...six(233), ran(2, 342)]));
    await g.sync();
    on('score_one_truth');
    const { loadFeedPlanVerdicts } = await import('@/lib/feed/plan-verdicts');
    const page = async () => Object.fromEntries([...await loadFeedPlanVerdicts(g.dbMock.createServerClient() as never, tables().athlete_activities as never, { athleteId: ME, isStaff: false })].map(([id, v]) => [id, v.score]));
    const right = await page();
    expect(Object.keys(right).sort()).toEqual([old, now].sort());
    reads.all = COPIES;
    expect(await page()).toEqual({ [old]: right[old] });
    reads.all = null;
    expect(await page()).toEqual(right);
  });
  it('a run that was just saved: the question after it and the matcher go on, and no match is made while its copies are not read', async () => {
    reps(); const id = run(`${TUE}T06:10`, byStep([ran(2, 338), ...six(233), ran(2, 342)]));
    on('score_one_truth');
    const { resolveExecutionVerdict } = await import('@/lib/plan-execution/resolve'), { DEFAULT_TOLERANCES } = await import('@/lib/academy/adherence');
    const { notifyMainWorkoutFeedback } = await import('@/lib/post-workout');
    const opened = () => resolveExecutionVerdict(g.dbMock.createServerClient() as never, id, DEFAULT_TOLERANCES);
    expect((await g.openedOf(id))?.score).toBe(100);
    reads.all = COPIES;
    await expect(opened()).rejects.toBeTruthy();
    expect(tables().activity_plan_matches).toEqual([]);
    await expect(notifyMainWorkoutFeedback({ athleteId: ME, dateStr: TUE })).resolves.toBeUndefined();
    expect(asked.n).toBe(1);
    expect(tables().athlete_activities.map((r) => r.id)).toEqual([id]);
    await g.sync();
    expect(g.dayMatched(id)).toBe(2);
    reads.all = null;
    expect((await opened())?.score).toBe(100);
  });
  it('the academy week opens: the run is done, and its score is in no average and no count', async () => {
    reps(); const id = run(`${TUE}T06:10`, byStep([ran(2, 338), ...six(233), ran(2, 342)]));
    await g.sync();
    on('score_one_truth');
    const right = await g.academyWeek();
    expect(right).toMatchObject({ completedCount: 1, gradedCount: 1, avgAccuracy: 1 });
    reads.all = STEPS;
    const week = await g.academyWeek(), row = week.workouts.find((w) => w.actual?.id === id)!;
    expect(row).toMatchObject({ completed: true, execution: null, scoreUnread: true, workPace: null });
    expect(week).toMatchObject({ plannedCount: right.plannedCount, completedCount: 1, completionRate: right.completionRate, gradedCount: 0, avgAccuracy: null });
    reads.all = null;
    expect(await g.academyWeek()).toEqual(right);
    expect(JSON.stringify(right)).not.toContain('scoreUnread');
  });
  it.each([[true, [100, 100, 50]], [false, [250]]] as const)('the watch\'s steps of 250 runs, switch on: %s', async (oneTruth, sizes) => {
    reps(); for (let i = 0; i < 250; i++) run(`2026-12-${28 + (i % 4)}T${String(Math.floor(i / 12)).padStart(2, '0')}:${String(Math.floor((i % 12) / 4) * 20).padStart(2, '0')}`, byKm([ran(1, 300)]));
    if (oneTruth) on('score_one_truth');
    const real = g.dbMock.createServerClient() as unknown as { from: (t: string) => { select: (c: string) => { in: (c: string, ids: string[]) => unknown } } }, asked: number[] = [];
    const db = new Proxy(real, { get: (o, k) => (k !== 'from' ? Reflect.get(o, k) : (table: string) => {
      const q = o.from(table), select = q.select.bind(q);
      return Object.assign(q, { select: (c: string) => { const r = select(c), within = r.in.bind(r); if (c === 'id, executed_workout') r.in = (col, ids) => { asked.push(ids.length); return within(col, ids); }; return r; } });
    }) });
    const { loadFeedPlanVerdicts } = await import('@/lib/feed/plan-verdicts');
    await loadFeedPlanVerdicts(db as never, tables().athlete_activities as never, { athleteId: ME, isStaff: false });
    expect(asked).toEqual(sizes);
  });
  // The last three name no score of this run: there the answer is the same but for the pace of its main part.
  it.each(['me', 'week-view', 'week-vs-plan', 'adherence', 'workout', 'week-board', 'month', 'queue'])('academy/%s opens, with no score in it', async (name) => {
    reps(); run(`${TUE}T06:10`, byStep([ran(2, 338), ...six(233), ran(2, 342)]));
    await g.sync();
    on('score_one_truth');
    const { GET } = await import(`@/app/api/academy/${name}/route.ts`) as { GET: (r: unknown) => Promise<Response> };
    const get = async () => { const res = await GET(new NextRequest(`http://x/api/academy/${name}?athleteId=${ME}&weekStart=${g.WEEK}&month=2026-12&date=${TUE}`)); return [res.status, await res.text()] as const; };
    const right = await get();
    expect(right[0]).toBe(200);
    const scored = !['week-board', 'month', 'queue'].includes(name);
    if (scored) expect(right[1]).toMatch(SCORE);
    reads.all = STEPS;
    const now = await get();
    expect(now[0]).toBe(200);
    expect(now[1]).not.toMatch(SCORE);
    if (!scored) expect(now[1].replace(/"actualPace":[^,}]+/g, '')).toBe(right[1].replace(/"actualPace":[^,}]+/g, ''));
    reads.all = null;
    if (scored) expect((await get())[1]).toMatch(SCORE);
  });
  it('a list of runs: those before the switch keep their score, the covered ones have none and say why', async () => {
    plan([workout(2, 'אימון', [km('active', 12, [290, 300])])], { week_start_date: '2026-12-20' }); reps();
    const old = run('2026-12-22T06:10', byKm([ran(12, 295)])), now = run(`${TUE}T06:10`, byStep([ran(2, 338), ...six(233), ran(2, 342)]));
    await g.sync();
    on('score_one_truth');
    const { resolveExecutionSummaries } = await import('@/lib/plan-execution/resolve'), { DEFAULT_TOLERANCES } = await import('@/lib/academy/adherence');
    const list = async () => Object.fromEntries((await resolveExecutionSummaries(g.dbMock.createServerClient() as never, [old, now], DEFAULT_TOLERANCES)).map((s) => [s.activityId, s]));
    const right = await list();
    expect(right[old].score).not.toBeNull();
    expect(right[now].score).toBe(100);
    reads.all = COPIES;
    expect(await list()).toEqual({ [old]: right[old], [now]: { activityId: now, status: 'ungraded', score: null, direction: 'unknown', workoutName: null, unread: true } });
    reads.all = null;
    expect(await list()).toEqual(right);
  });
  it('evidence for a pace change: a run whose score was not read is none, and the coach is told', async () => {
    plan([workout(2, 'שלי', [km('active', 12, [290, 300])])], { athlete_id: ME }); run(`${TUE}T06:10`, byKm([ran(12, 280)]));
    await g.sync();
    on('score_one_truth');
    const { loadEvidence } = await import('@/lib/academy/coach-tools-server');
    const ask = async () => { let unread = false; const all = await loadEvidence(g.dbMock.createServerClient() as never, [ME], { [ME]: 270 }, '2027-01-04', () => { unread = true; }); return { unread, runs: all[ME].paceSessions.length, days: all[ME].weeks.flatMap((w) => w.sessions).length }; };
    expect(await ask()).toEqual({ unread: false, runs: 1, days: 1 });
    reads.all = STEPS;
    expect(await ask()).toEqual({ unread: true, runs: 0, days: 1 });
  });
});
