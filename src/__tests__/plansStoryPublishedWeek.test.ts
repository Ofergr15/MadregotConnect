import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clubWeeksDb } from './helpers/club-weeks';

/** GET /api/plans/story: a runner's text comes from the published week; staff have the latest row. Synthetic data only. */
let db: ReturnType<typeof clubWeeksDb>;
let caller: Record<string, unknown>;
vi.mock('@/lib/auth/self-or-staff', () => ({ resolveVerifiedCaller: async () => ({ denied: null, caller }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
const { GET } = await import('@/app/api/plans/story/route');

const WEEK = '2026-12-13';
const pace = (s: number) => ({ targetPaceMinPerKm: s, targetPaceMaxPerKm: s });
const list = (sec: number, step: object = {}) => ({ workouts: [{ dayOfWeek: 2, name: 'Run', workoutKey: 'k1', steps: [{ order: 0, type: 'interval', durationType: 'distance', durationValue: 5000, targetType: 'pace', ...pace(sec), ...step }] }] });
const packs = (sec: number) => ({ group1: list(sec), group2: list(sec + 20), group3: list(sec + 40) });
const all = { group2Pace: { min: 260, max: 260 }, group3Pace: { min: 280, max: 280 } };
const get = async () => {
  const res = await GET(new Request(`http://x/api/plans/story?weekStart=${WEEK}&key=k1&type=tempo&km=5&day=2`));
  return res.status === 200 ? (await res.json()).text as string : res.status;
};
beforeEach(() => {
  db = clubWeeksDb();
  caller = { athleteId: 'a1', isStaff: false, isSuperUser: false };
  vi.spyOn(console, 'warn').mockClear().mockImplementation(() => {});
});

describe('GET /api/plans/story, by whether the week is published', () => {
  it('published: the three packs, for a runner and for staff', async () => {
    db.week(WEEK, 'pushed', packs(240));
    const text = await get();
    for (const p of ['4:00', '4:20', '4:40']) expect(text).toContain(p);
    caller.isStaff = true;
    expect(await get()).toBe(text);
  });
  it('a draft alone: none for a runner; staff see it', async () => {
    db.week(WEEK, 'draft', packs(200));
    expect(await get()).toBe(404);
    for (const who of ['isStaff', 'isSuperUser']) {
      caller = { athleteId: 'a1', isStaff: false, isSuperUser: false, [who]: true };
      expect(await get()).toContain('3:20');
    }
    expect(console.warn).not.toHaveBeenCalled();
  });
  it('a draft beside the published row: the published paces', async () => {
    db.week(WEEK, 'pushed', packs(240)); db.week(WEEK, 'draft', packs(200));
    expect(await get()).toContain('4:00');
    caller.isStaff = true;
    expect(await get()).toContain('3:20');
  });
  it('a draft saved over it: the copy that was sent, all three packs', async () => {
    db.week(WEEK, 'draft', packs(200)); db.sent(WEEK, list(240, all));
    const text = await get();
    for (const p of ['4:00', '4:20', '4:40']) expect(text).toContain(p);
  });
  it("a sent copy with pack 1's paces alone is not everybody's: the screen's own text", async () => {
    db.week(WEEK, 'draft', packs(200)); db.sent(WEEK, list(240), { source: { kind: 'pwa' } });
    expect(await get()).toBe(404);
  });
  it('taken back: none', async () => {
    db.week(WEEK, 'draft', packs(240)); db.sent(WEEK, list(240), { state: 'unpublished' });
    expect(await get()).toBe(404);
  });
  it.each(['weekly_plans', 'weekly_plan_versions'])('%s not read: none, and logged', async (table) => {
    db.week(WEEK, 'draft', packs(200)); db.sent(WEEK, list(240, all)); db.fails(table);
    expect(await get()).toBe(404);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('plans.story'));
  });
});
