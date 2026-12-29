// `score_one_truth`: what the runs held under "today" in planVsActualWork / Day / Who come to when it is on, beside what they are today, and
// the runs that are not as asked, which never come out better for it.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FEATURES, isAdminOnlyFeature, SERVER_READ_FEATURES } from '@/lib/features/flags';
import { flattenPlannedSteps } from '@/lib/academy/segments';
import { readSession } from '@/lib/plan-execution/session-laps';
import * as g from './helpers/graded-run';
vi.hoisted(() => { process.env.TZ = 'UTC'; });
vi.setConfig({ testTimeout: 60_000 });
const dates = vi.hoisted(() => ({ DAY_LATE_FROM: null as string | null, MAIN_PARTS_FROM: '2026-12-27' as string | null, NO_WARMUP_FROM: '2026-12-27' as string | null, ONE_TRUTH_FROM: '2026-12-27' as string | null }));
vi.mock('@/lib/plan-execution/grade-dates', () => dates);
vi.mock('@/lib/supabase/server', async () => (await import('./helpers/graded-run')).dbMock);
vi.mock('@/lib/auth/self-or-staff', async (o) => (await import('./helpers/graded-run')).authMock(o as never));
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-04T09:00:00+02:00') }); });
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { g.reset(); dates.ONE_TRUTH_FROM = '2026-12-27'; });
const { km, min, times, workout, ran, set, byStep, byKm, plan, run, tables, ME, PACKS } = g;

const ON = '100 on_target', TUE = '2026-12-29';
const on = (set_at = '2026-12-20T09:00:00Z', ...keys: string[]) => (keys.length ? keys : ['score_one_truth']).forEach((feature) => tables().feature_enablements.push({ feature, scope_type: 'club', scope_id: '*', enabled: true, set_at }));
const REPS = [km('warmup', 2, [330, 350]), times(6, km('interval', 1, [230, 236]), km('recovery', 0.4)), km('cooldown', 2, [330, 350])];
const reps = () => plan([workout(2, 'אינטרוולים 6×1000', REPS, { distanceMinKm: 12.4 })]);
const session = (list: g.Ran[], warm = 2, cool = 2) => [...(warm ? [ran(warm, 338)] : []), ...list, ...(cool ? [ran(cool, 342)] : [])];
const six = (sec: number, n = 6) => set(n, ran(1, sec), ran(0.4, 410));
const at = (laps: g.Lap[], more: g.Row = {}) => run(`${TUE}T06:10`, laps, more);
const STEADY = () => plan([workout(2, 'אימון', [km('active', 12, [290, 300])])]);
const TEMPO = () => plan([workout(2, 'טמפו', [km('warmup', 3, [320, 340]), km('active', 8, [250, 255]), km('cooldown', 2, [320, 340])])]);
const tempo = (sec: number) => byKm([ran(3, 330), ran(8, sec), ran(2, 332)]);
const packs3 = () => plan(Object.fromEntries([230, 245, 260].map((p, i) => [`group${i + 1}`, { workouts: [workout(2, 'אימון', [km('warmup', 2), times(6, km('interval', 1, p), km('recovery', 0.4)), km('cooldown', 2)], { distanceMinKm: 12.4 })] }])));
const COPY = 'feed + run page + opened run + many runs: 100 on_target | academy week: no score';

type Row = [name: string, put: () => string, today: string, one: string, afterSync?: () => void];
const TABLE: Row[] = [
  ['1. repeats as asked, automatic laps', () => { reps(); return at(byKm(session(six(233)))); }, '58 too_slow', ON],
  ['2. repeats as asked, no warm-up recorded: only the kilometres that are missing', () => { reps(); return at(byStep(session(six(233), 0))); }, '38 mixed', '99 too_short'],
  ['2. repeats as asked, no cool-down recorded', () => { reps(); return at(byStep(session(six(233), 2, 0))); }, '91 too_slow', '99 too_short'],
  ['3. a race that staff wrote', () => {
    plan([workout(2, 'טמפו', [km('active', 12, 230)])]); plan({ workouts: [workout(2, 'מרוץ 10', [km('active', 10, 225)])], manual: true, personalDays: [2] } as never, { athlete_id: ME, status: 'draft' });
    return at(byKm([ran(10, 223)]));
  }, `feed + run page: ${ON} | opened run + many runs + academy week: 96 too_short`, ON],
  ['4. the runner said it was with pack 3', () => { g.reset({ group_id: PACKS[1] }); packs3(); return at(byStep(session(six(260)))); },
    `feed + run page: ${ON} | opened run + many runs + academy week: 89 too_slow`, ON, () => Object.assign(tables().activity_plan_matches[0], { ran_lane: 3, resolved_lane: 3, lane_source: 'manual' })],
  ['6. 8 of 12 km', () => { STEADY(); return at(byKm([ran(8, 295)])); }, 'feed + run page + academy week: 73 too_short | opened run + many runs: no score', '73 too_short'],
  ['6. 15 of 12 km', () => { STEADY(); return at(byKm([ran(15, 295)])); }, 'feed + run page + academy week: 85 too_long | opened run + many runs: no score', '85 too_long'],
  ['6. 5 km of 50 minutes', () => { plan([workout(2, 'קל', [min('active', 50)])]); return at(byKm([ran(5, 332)])); }, 'feed + run page + academy week: 39 too_short | opened run + many runs: no score', '39 too_short'],
  ["7. the phone's copy", () => { reps(); at(byStep(session(six(233)))); return run(`${TUE}T06:11`, byKm([ran(12.3, 293)]), { source: 'strava' }); }, 'feed + run page: 32 mixed | opened run + many runs + academy week: no score', COPY],
  ["7. the phone's copy, with the match on it", () => { reps(); const phone = run(`${TUE}T06:10`, byKm([ran(12.4, 293)]), { source: 'strava' }); run(`${TUE}T06:11`, byStep(session(six(233)))); return phone; }, 'feed + run page + opened run + many runs: 32 mixed | academy week: no score', COPY],
  ['tempo, automatic laps', () => { TEMPO(); return at(tempo(253)); }, `feed + run page: ${ON} | opened run + many runs + academy week: no score`, ON],
  ['tempo, automatic laps, slow', () => { TEMPO(); return at(tempo(280)); }, 'feed + run page: 83 too_slow | opened run + many runs + academy week: no score', '83 too_slow'],
];
describe('beside today', () => {
  it.each(TABLE)('%s', async (_, put, today, one, afterSync) => {
    const id = put();
    await g.sync();
    afterSync?.();
    expect(await g.verdict(id)).toBe(today);
    on();
    expect(await g.verdict(id)).toBe(one);
  });
});

/** The score on all five screens, or a failure when they do not agree. */
const scoreOf = async (id: string) => { const says = await g.verdict(id); expect(says).toMatch(/^\d+ \w+$/); return { score: Number(says.split(' ')[0]), says }; };
describe('a run that is not as asked never comes out better than by the lap button, and never as asked', () => {
  const half = [...six(210, 3), ...six(258, 3)], turn = [210, 256, 210, 256, 210, 256].flatMap((s) => six(s, 1));
  const cut = [...six(233, 5), ran(1.4, 340)], fade = [225, 233, 241, 249, 257, 265].flatMap((s) => six(s, 1));
  it.each<[string, g.Ran[]]>([
    ['too slow', session(six(255))], ['too fast', session(six(212))], ['half fast, half slow', session(half)], ['fast and slow in turn', session(turn)], ['slower and slower', session(fade)],
    ['five of six, and a jog', session(cut)], ['five of six', session(six(233, 5))], ['four of six', session(six(233, 4))],
    ['all at one pace, no rests', session([ran(8.4, 285)])], ['all of it at the pace of the repeats', [ran(12.4, 233)]],
  ])('automatic laps, %s', async (_, list) => {
    reps(); const id = at(byKm(list));
    await g.sync();
    on();
    const auto = await g.verdict(id);
    expect(auto).not.toContain('on_target');
    g.reset(); reps(); const lapped = at(byStep(list));
    await g.sync();
    const by = await g.verdict(lapped), n = (s: string) => Number(/\d+/.exec(s)?.[0] ?? 0);
    if (/^\d+ \w+$/.test(by) && /^\d+ \w+$/.test(auto)) expect(n(auto)).toBeLessThanOrEqual(Math.max(n(by), 85));
  });
  it.each<[string, g.Ran[], number]>([
    ['the first repeat too fast', [ran(1, 200), ran(0.4, 410), ...six(233, 5)], 98], ['the first two repeats too fast', [...six(200, 2), ...six(233, 4)], 94],
    ['all of them slow', six(255), 86], ['all of them fast', six(205), 80],
  ])('no warm-up, and %s', async (_, list, most) => {
    reps(); const id = at(byStep(session(list, 0)));
    await g.sync();
    on();
    const { score, says } = await scoreOf(id);
    expect(says).not.toMatch(/on_target|too_short/);
    expect(score).toBeLessThanOrEqual(most);
  });
  it('no warm-up and four of six: as today', async () => {
    reps(); const id = at(byStep(session(six(233, 4), 0)));
    await g.sync();
    const today = await g.verdict(id);
    on();
    const now = await g.verdict(id);
    expect(now.replace(/^.*?(\d+ \w+).*$/, '$1')).toBe(today.replace(/^.*?(\d+ \w+).*$/, '$1'));
    expect(now).not.toContain('on_target');
  });
  it('a warm-up run at the pace of the repeats is not a repeat', async () => {
    reps(); const id = at(byStep([ran(2, 233), ...six(255), ran(2, 342)]));
    await g.sync();
    const today = await g.verdict(id);
    on();
    expect(await g.verdict(id)).toBe(today);
  });
});

describe('the laps by themselves', () => {
  const flat = flattenPlannedSteps(workout(2, 'x', REPS) as never);
  const pace = (list: g.Ran[], how = byKm) => { const r = readSession(flat, how(list)); return r && r.laps[r.lapFor[1]].averagePace; };
  it.each([1.6, 1.75, 2, 2.3, 2.45])('automatic laps after %s km of warm-up: the pace of the repeats, within 10 seconds', (warm) => {
    for (const sec of [212, 233, 255]) { const p = pace(session(six(sec), warm)); expect(p === null || Math.abs(p! - sec) <= 10).toBe(true); }
  });
  it('120 sets that were not run as asked are never read as asked, and most of 40 that were are read', () => {
    let seed = 99;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const list = (secs: number[]) => session(secs.flatMap((s) => [ran(1, s + rnd() * 8 - 4), ran(0.4, 406 + rnd() * 8)]), Math.round(16 + rnd() * 9) / 10, 1.5 + rnd());
    const inBand = (secs: number[]) => { const p = pace(list(secs)); return typeof p === 'number' && p >= 220 && p <= 246; };
    const bad = [[210, 210, 210, 258, 258, 258], [210, 256, 210, 256, 210, 256], [233, 233, 280, 233, 233, 233], [233, 233, 233, 233, 233], [233, 233, 233, 233], [258, 258, 258, 258, 258, 258]];
    for (const secs of bad) for (let i = 0; i < 20; i += 1) expect(inBand(secs), secs.join()).toBe(false);
    expect(Array.from({ length: 40 }, () => inBand(Array(6).fill(233))).filter(Boolean).length).toBeGreaterThanOrEqual(28);
  });
  it('laps that are the steps stay as they are', () => {
    expect(pace(session(six(233)), byStep)).toBeNull();
    expect(pace(session(six(233), 3), byStep)).toBeNull();
    expect(readSession(flat, [])).toBeNull();
  });
});

describe('when', () => {
  const low = () => { reps(); return at(byStep(session(six(233), 0))); };
  it('off, or on before its day: as today, and nothing is read before the day', async () => {
    const id = low(); await g.sync();
    dates.ONE_TRUTH_FROM = '2027-02-07'; on();
    expect(await g.verdict(id)).toBe('38 mixed');
    dates.ONE_TRUTH_FROM = null;
    expect(await g.verdict(id)).toBe('38 mixed');
  });
  it('turned on in the middle of a week: that week stays, the next one is by the new rule', async () => {
    const id = low(); await g.sync(); on(`${TUE}T20:00:00Z`);
    expect(await g.verdict(id)).toBe('38 mixed');
    plan([workout(0, 'אינטרוולים 6×1000', REPS, { distanceMinKm: 12.4 })], { week_start_date: '2027-01-03' });
    const next = run('2027-01-03T06:10', byStep(session(six(233), 0)));
    await g.sync();
    expect(await g.verdict(next)).toBe('99 too_short');
    expect(await g.verdict(id)).toBe('38 mixed');
  });
  it('together with rows 115 and 180, which alone make these two lower', async () => {
    const id = low(); await g.sync(); on('2026-12-20T09:00:00Z', 'athlete_score_no_warmup', 'athlete_score_all_main_parts');
    expect(await g.verdict(id)).toBe('29 too_slow');
    on();
    expect(await g.verdict(id)).toBe('99 too_short');
    g.reset(); reps(); const auto = at(byKm(session(six(233)))); await g.sync(); on('2026-12-20T09:00:00Z', 'athlete_score_no_warmup', 'athlete_score_all_main_parts');
    expect(await g.verdict(auto)).toBe('44 too_slow');
    on();
    expect(await g.verdict(auto)).toBe(ON);
  });
  it('a moved pack, and a second workout on the day, stay in the academy\'s week as today', async () => {
    g.reset({ group_id: PACKS[2] }); on();
    [['2000-01-01', 0], [TUE, 2]].forEach(([from_date, p], i) => tables().athlete_pack_history.push({ id: `h${i}`, athlete_id: ME, group_id: PACKS[p as number], from_date, created_at: `${TUE}T01:00:0${i}Z` }));
    packs3(); const id = at(byStep(session(six(260)))); await g.sync();
    expect(await g.verdict(id)).toBe(`feed + run page + opened run + many runs: ${ON} | academy week: 54 too_slow`);
    g.reset(); on(); plan([workout(2, 'קל', [km('active', 8)], { partIndex: 1, partKind: 'morning' }), workout(2, 'ערב', [km('active', 5)], { partIndex: 2, partKind: 'evening' })]);
    const b = run(`${TUE}T18:10`, byKm([ran(5, 330)])); await g.sync();
    expect(await g.verdict(b)).toBe(`feed + run page + opened run + many runs: ${ON} | academy week: 50 too_short`);
  });
  it('a row that says when it was turned on is needed, a club one, by an admin', async () => {
    const id = low(); await g.sync();
    tables().feature_enablements.push({ feature: 'score_one_truth', scope_type: 'club', scope_id: '*', enabled: true, set_at: null }, { feature: 'score_one_truth', scope_type: 'athlete', scope_id: ME, enabled: true, set_at: '2026-12-20T09:00:00Z' });
    expect(await g.verdict(id)).toBe('38 mixed');
    expect(FEATURES.score_one_truth.defaultEnabled).toBe(false);
    expect(isAdminOnlyFeature('score_one_truth')).toBe(true);
    expect(SERVER_READ_FEATURES).toContain('score_one_truth');
  });
});

// The app lowers a run that is more than 15% short: by the main block when both of its lengths are sent, else by the whole run (ScoreRingRule.swift).
describe('what the app shows', () => {
  type Block = { plannedKm: number | null; ranKm: number | null } | null | undefined;
  const app = (score: number, ranKm: number, askedKm: number, block: Block) => {
    const [is, of] = block?.plannedKm != null && block.ranKm != null ? [block.ranKm, block.plannedKm] : [ranKm, askedKm];
    return is < of * 0.85 ? Math.min(score, 99, Math.floor((is / of) * 100)) : score;
  };
  const shown = async (id: string) => {
    const feed = (await g.feedOf(id))!, page = (await g.pageOf(id)).verdict, ranKm = Number(tables().athlete_activities.find((r) => r.id === id)!.distance) / 1000, s = page.paceScope;
    return { card: app(feed.score!, ranKm, feed.plannedKm!, feed.mainBlock), page: app(page.score, ranKm, 12.4, s && { plannedKm: s.plannedLengthM / 1000, ranKm: s.ranLengthM / 1000 }), pace: page.metrics.find((m: { key: string }) => m.key === 'pace').actual, s };
  };
  it.each<[string, () => g.Ran[], number]>([
    ['no warm-up', () => session(six(233), 0), 99], ['no cool-down', () => session(six(233), 2, 0), 99], ['no warm-up, and all of them slow', () => session(six(255), 0), 78],
  ])('%s: the number the server gave, on the card and on the page', async (_, list, score) => {
    reps(); const id = at(byStep(list()));
    await g.sync();
    expect((await shown(id)).s).toBeNull();
    on('2026-12-20T09:00:00Z', 'score_one_truth', 'athlete_score_no_warmup', 'athlete_score_all_main_parts');
    const now = await shown(id);
    expect((await g.verdict(id)).split(' ')[0]).toBe(String(score));
    expect(now).toMatchObject({ card: score, page: score, s: { label: '', truncated: false, plannedLengthM: 6000 } });
    expect(Math.abs(now.pace - (score === 78 ? 255 : 233))).toBeLessThanOrEqual(2);
  });
  it('a session cut short is still lowered: no block is sent for it', async () => {
    reps(); const id = at(byStep(session(six(233, 4), 0)));
    await g.sync();
    on('2026-12-20T09:00:00Z', 'score_one_truth', 'athlete_score_no_warmup', 'athlete_score_all_main_parts');
    expect((await g.feedOf(id))?.mainBlock ?? null).toBeNull();
    expect((await g.pageOf(id)).verdict.paceScope).toBeNull();
  });
});
