import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { defaultPackGoalKm, packWeekTotals, PACK_GOAL_STEP_KM } from '@/lib/club/pack-goal';

/** F-05 (design/screens-19-12/12-feed-pack-goal): the pack's shared week goal on GET /api/club/today. */
describe('pack week goal', () => {
  it('rounds last week up to the next 50 km (468 → 500)', () => {
    expect(PACK_GOAL_STEP_KM).toBe(50);
    expect(defaultPackGoalKm(468)).toBe(500);
    expect(defaultPackGoalKm(451)).toBe(500);
    expect(defaultPackGoalKm(12)).toBe(50);
  });

  it('keeps an exact multiple, even through a float sum', () => {
    expect(defaultPackGoalKm(500)).toBe(500);
    expect(defaultPackGoalKm(450.00000001)).toBe(450);
  });

  it('has no goal when the pack ran nothing last week', () => {
    expect(defaultPackGoalKm(0)).toBeNull();
    expect(defaultPackGoalKm(-3)).toBeNull();
    expect(defaultPackGoalKm(Number.NaN)).toBeNull();
  });

  it('sums this week and last week over every mate, to 0.1 km', () => {
    const thisWeek = new Map([['a', 23], ['b', 31.44], ['c', 0]]);
    const lastWeek = new Map([['a', 61.2], ['b', 406.8], ['c', 0]]);
    expect(packWeekTotals(thisWeek, lastWeek)).toEqual({ totalKm: 54.4, lastWeekKm: 468, goalKm: 500, goalSource: 'default' });
  });

  it('says where the goal came from only when there is one', () => {
    const none = packWeekTotals(new Map([['a', 5]]), new Map([['a', 0]]));
    expect(none.goalKm).toBeNull();
    expect(none.goalSource).toBeNull();
    expect(none.totalKm).toBe(5);
  });

  it('is on the pack block of /api/club/today, from the same maps that rank the pack', () => {
    const route = readFileSync('src/app/api/club/today/route.ts', 'utf8');
    expect(route).toMatch(/import \{ packWeekTotals \} from '@\/lib\/club\/pack-goal';/);
    expect(route).toMatch(/\.\.\.packWeekTotals\(thisWeek, lastWeek\)/);
    // Still members only, still active members only.
    expect(route).toMatch(/resolveVerifiedCaller/);
    expect(route).toMatch(/\.eq\('status', 'active'\)/);
  });
});
