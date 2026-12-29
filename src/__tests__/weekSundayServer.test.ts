import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';

/**
 * Card 103: a week of km is Sunday to Saturday also where no request asks for it (the streak badges, an event's 8-week
 * average, the AI coach), by the club row of `native_week_sun_sat`. At the edges of the week on Israel's clock, on a UTC
 * server. A run's start_time is the runner's wall clock written as UTC. Setting process.env.TZ puts this file in its own process.
 */
const pushes: string[] = [];
vi.mock('@/lib/push', () => ({ notifyAthlete: async (o: { tag: string }) => { pushes.push(o.tag); } }));
vi.mock('@/lib/prs/exclusions-store', async (orig) => ({ ...(await orig() as object), readPrExclusions: async () => undefined }));
vi.mock('@/lib/prs/attach-laps', () => ({ attachLapsForPrs: async (_db: unknown, _id: string, runs: unknown[]) => runs }));
let on = false;
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async (key: string) => key === 'native_week_sun_sat' && on }));
let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { checkAndAwardBadges } = await import('@/lib/badges/award-engine');
const { loadRunnerData } = await import('@/lib/events/runner-data');
const { buildCoachTools } = await import('@/lib/ai-coach/tools');
const { buildProfileHeadline, cachedHeadline, invalidateHeadline } = await import('@/lib/athletes/profile-headline');

const A = 'runner-1';
const run = (start: string, km = 10) => ({ id: start, athlete_id: A, activity_name: 'Run', activity_type: 'running', start_time: `${start}:00+00:00`, distance: km * 1000, duration: km * 300, elevation_gain: 0 });
const put = (...starts: string[]) => { for (const s of starts) db.tables.athlete_activities.push(run(s)); };
const originalTz = process.env.TZ;
beforeAll(() => { process.env.TZ = 'UTC'; });
afterAll(() => { if (originalTz === undefined) delete process.env.TZ; else process.env.TZ = originalTz; });
beforeEach(() => {
  on = true; pushes.length = 0;
  db = createMemoryDb({
    schema: {
      badges: ['id', 'code', 'name_he', 'name_en', 'icon', 'icon_url', 'rule_type', 'rule_params', 'active'],
      athlete_badges: ['athlete_id', 'badge_id', 'context'],
      athlete_activities: ['id', 'athlete_id', 'activity_name', 'activity_type', 'start_time', 'distance', 'duration', 'elevation_gain'],
      athletes: ['id', 'created_at', 'approved'],
      feed_items: ['type', 'author_athlete_id', 'occurred_at', 'payload'],
    },
    unique: { athlete_badges: [['athlete_id', 'badge_id']] },
  });
  db.tables.athletes.push({ id: A, created_at: '2025-01-01T00:00:00Z', approved: true });
});
afterEach(() => { vi.useRealTimers(); invalidateHeadline(); });
const at = (iso: string) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(iso)); };
const streakBadge = (weeks: number) => db.tables.badges.push({ id: `s${weeks}`, code: `s${weeks}`, name_he: 's', name_en: 's', icon: 'x', icon_url: null, rule_type: 'streak_weeks', rule_params: { weeks }, active: true });
const award = async () => (await checkAndAwardBadges(A)).awarded.map((b) => b.code);

describe('the streak badges', () => {
  // 2026-12-19 is a Saturday, 2026-12-20 a Sunday, 2026-12-21 a Monday.
  it('Saturday 23:30 and Sunday 00:30 are two weeks from Sunday, and one from Monday', async () => {
    at('2026-12-20T10:00:00Z'); streakBadge(2); put('2026-12-19T23:30', '2026-12-20T00:30');
    on = false;
    expect(await award()).toEqual([]);
    on = true;
    expect(await award()).toEqual(['s2']);
  });
  it('Sunday 00:30 and Monday 00:30 are one week from Sunday, and two from Monday', async () => {
    at('2026-12-21T10:00:00Z'); streakBadge(2); put('2026-12-20T00:30', '2026-12-21T00:30');
    expect(await award()).toEqual([]);
    on = false;
    expect(await award()).toEqual(['s2']);
  });
  it('the week changes at midnight in Israel: at Sunday 00:30 (Saturday in UTC) last week still holds the streak', async () => {
    at('2026-12-19T22:30:00Z'); streakBadge(2); put('2026-12-06T07:00', '2026-12-13T07:00');
    expect(await award()).toEqual(['s2']);
  });
  it.each([
    ['clocks forward, 27.3.2026', '2026-03-29T10:00:00Z', ['2026-03-15T07:00', '2026-03-28T23:30', '2026-03-29T00:30']],
    ['clocks back, 25.10.2026', '2026-10-25T10:00:00Z', ['2026-10-11T07:00', '2026-10-24T23:30', '2026-10-25T00:30']],
  ])('%s: three weeks in a row, none lost and none twice', async (_n, now, runs) => {
    at(now); streakBadge(3); streakBadge(4); put(...runs);
    expect(await award()).toEqual(['s3']);
  });

  it('a badge already given stays, and is not given, posted or pushed again, whichever week is counted', async () => {
    at('2026-12-21T10:00:00Z'); streakBadge(2); put('2026-12-20T00:30', '2026-12-21T00:30');
    on = false;
    expect(await award()).toEqual(['s2']);
    const row = structuredClone(db.tables.athlete_badges);
    on = true; // the streak is one week now
    expect(await award()).toEqual([]);
    expect(await award()).toEqual([]);
    put('2026-12-13T07:00'); // two weeks from Sunday too
    expect(await award()).toEqual([]);
    expect(db.tables.athlete_badges).toEqual(row);
    expect(db.tables.feed_items).toHaveLength(1);
    expect(pushes).toEqual([`badge-s2-${A}`]);
  });
});

describe("an event's 8-week average: only weeks that are over", () => {
  const avg = async (now: string) => (await loadRunnerData(db.client as never, [A], new Date(now))).get(A)?.avgWeeklyKm8w;
  // The run is on Friday 2026-12-18: its week is over at Sunday 00:00, one day before the Monday week.
  it.each([
    ['Saturday 23:30', '2026-12-19T21:30:00Z', 0, 0],
    ['Sunday 00:30', '2026-12-19T22:30:00Z', 1.3, 0],
    ['Monday 00:30', '2026-12-20T22:30:00Z', 1.3, 1.3],
  ])('%s', async (_n, now, sunday, monday) => {
    put('2026-12-18T07:00');
    expect(await avg(now)).toBe(sunday);
    on = false;
    expect(await avg(now)).toBe(monday);
  });
});

describe("the AI coach's weekly km", () => {
  const ask = async () => {
    const tool = buildCoachTools(db.client as never, A, '2026-12-21').find((t) => t.name === 'get_weekly_volume')!;
    return tool.run({ weeks: 2 });
  };
  it('says which day its weeks begin on', async () => {
    put('2026-12-19T23:30', '2026-12-20T00:30', '2026-12-21T00:30');
    expect(await ask()).toEqual({ weeks_start_on: 'Sunday', weeks: [{ week_start: '2026-12-20', km: 20, runs: 2 }, { week_start: '2026-12-13', km: 10, runs: 1 }] });
    on = false;
    expect(await ask()).toEqual({ weeks_start_on: 'Monday', weeks: [{ week_start: '2026-12-21', km: 10, runs: 1 }, { week_start: '2026-12-14', km: 20, runs: 2 }] });
  });
});

describe('the profile headline', () => {
  const acts = ['2026-12-19T23:30', '2026-12-20T00:30', '2026-12-21T00:30'].map((s) => run(s));
  it.each([
    ['Saturday 23:30', '2026-12-19T21:30:00Z', '2026-12-13', 10],
    ['Sunday 00:30', '2026-12-19T22:30:00Z', '2026-12-20', 20],
    ['Monday 00:30', '2026-12-20T22:30:00Z', '2026-12-20', 20],
  ])('week=plan at %s', (_n, now, weekStart, weekKm) => {
    expect(buildProfileHeadline(acts, new Date(now), 0)).toMatchObject({ weekStart, weekKm, streakWeeks: weekStart === '2026-12-20' ? 2 : 1 });
  });
  it('a kept Monday answer is not given to week=plan, and both are dropped together', async () => {
    const load = (day: 0 | 1) => async () => buildProfileHeadline(acts, new Date('2026-12-21T10:00:00Z'), day);
    expect((await cachedHeadline('a', load(1), 0)).value.weekStart).toBe('2026-12-21');
    expect(await cachedHeadline('a', load(0), 1, 0)).toMatchObject({ hit: false, value: { weekStart: '2026-12-20' } });
    invalidateHeadline('a');
    expect((await cachedHeadline('a', load(1), 2)).hit).toBe(false);
    expect((await cachedHeadline('a', load(0), 2, 0)).hit).toBe(false);
  });
});
