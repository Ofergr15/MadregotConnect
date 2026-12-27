import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clubWeeksDb } from './helpers/club-weeks';

/** GET /api/feed/highlight: the week's target comes from a week the runner was given. Synthetic data only. */
let db: ReturnType<typeof clubWeeksDb>;
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { athleteId: 'a1' } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/plans/scope-server', async (orig) => ({ ...(await orig<object>()), youthPlanReader: async () => false }));
vi.mock('@/lib/plans/match-athlete-activities', () => ({ groupNumberForAthlete: async () => lane }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { GET } = await import('@/app/api/feed/highlight/route');

let lane = 1;
const WEEK = '2026-12-13';
const km = (n: number) => ({ workouts: [{ dayOfWeek: 2, name: 'Run', steps: [], distanceMinKm: n, distanceMaxKm: n }] });
const packs = (n: number) => ({ group1: km(n), group2: km(n), group3: km(n) });
const target = async () => {
  const { highlight } = await (await GET(new Request('http://x/api/feed/highlight'))).json();
  expect(highlight.week.km).toBe(8); // the card itself is always there
  return highlight.week.targetMax || 0;
};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-16T10:00:00Z') });
  lane = 1;
  db = clubWeeksDb({ athletes: ['id', 'is_academy', 'group_id'], challenges: ['id'], athlete_activities: ['athlete_id', 'activity_type', 'start_time', 'distance', 'duration'] });
  db.tables.athletes.push({ id: 'a1', is_academy: false, group_id: 'g1' });
  db.tables.athlete_activities.push({ athlete_id: 'a1', activity_type: 'running', start_time: `${WEEK}T06:00:00+00:00`, distance: 8000, duration: 2400 });
  for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockClear().mockImplementation(() => {});
});
afterEach(() => vi.useRealTimers());

describe("the club's week", () => {
  it.each(['pushed', 'partial'])('%s: its km, also beside a newer draft', async (status) => {
    db.week(WEEK, status, packs(50));
    expect(await target()).toBe(50);
    db.week(WEEK, 'draft', packs(90));
    expect(await target()).toBe(50);
  });
  it('a draft alone, or a week taken back: no target', async () => {
    db.week(WEEK, 'draft', packs(90));
    expect(await target()).toBe(0);
    db.sent(WEEK, km(50), { state: 'unpublished' });
    expect(await target()).toBe(0);
    expect(console.warn).not.toHaveBeenCalled();
  });
  it('a draft saved over it: the copy that was sent', async () => {
    db.week(WEEK, 'draft', packs(90)); db.sent(WEEK, km(50));
    expect(await target()).toBe(50);
  });
  it("a sent copy with pack 1's week alone: its km for pack 1, no target for the others, never the draft's", async () => {
    db.week(WEEK, 'draft', packs(90)); db.sent(WEEK, km(50), { source: { kind: 'pwa' } });
    expect(await target()).toBe(50);
    for (lane of [2, 3]) expect(await target()).toBe(0);
    expect(console.warn).not.toHaveBeenCalled();
  });
  it.each(['weekly_plan_versions'])('%s not read: no target, and logged', async (table) => {
    db.week(WEEK, 'draft', packs(90)); db.sent(WEEK, km(50)); db.fails(table);
    expect(await target()).toBe(0);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('feed.highlight'));
  });
});

describe("the runner's own week", () => {
  const own = { athlete_id: 'a1' };
  it("an unsent draft of the coach's does not count: the club's published week", async () => {
    db.week(WEEK, 'pushed', packs(50)); db.week(WEEK, 'draft', km(90), own);
    expect(await target()).toBe(50);
  });
  it('sent: it wins, whatever became of the club read', async () => {
    db.week(WEEK, 'draft', packs(90)); db.week(WEEK, 'pushed', km(30), own); db.fails('weekly_plan_versions');
    expect(await target()).toBe(30);
  });
  it('sent, and edited since: still theirs', async () => {
    db.week(WEEK, 'pushed', packs(50)); const mine = db.week(WEEK, 'draft', km(30), own);
    db.sent(WEEK, km(30), { plan_id: mine.id, athlete_id: 'a1' });
    expect(await target()).toBe(30);
  });
});
