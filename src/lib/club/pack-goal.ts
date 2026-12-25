// The pack's shared week goal on the feed top (design/screens-19-12/12-feed-pack-goal, F-05).
//
// GET /api/club/today already sums every pack mate's km for this plan week and for last
// week (to rank them). This turns those two maps into the three numbers the goal card
// draws: the pack's total so far, last week's total, and the goal.
//
// There is no goal column yet. Until a coach can set one (a `groups.weekly_goal_km`
// column = a migration, owner's call), the goal is last week's pack total rounded UP
// to the next 50 km (468 → 500), and `goalSource: 'default'` says so. A pack that ran
// nothing last week has no goal (null), never a made-up one.
//
// No new exposure: the totals are sums of numbers a member already sees for their own
// pack (the pack leaderboard lists every mate's week km).

export const PACK_GOAL_STEP_KM = 50;

const r1 = (n: number) => Math.round(n * 10) / 10;

const sum = (m: Map<string, number>) => [...m.values()].reduce((s, x) => s + (Number.isFinite(x) ? x : 0), 0);

/** Last week's pack total rounded up to the next 50 km; null when the pack ran nothing. */
export function defaultPackGoalKm(lastWeekKm: number): number | null {
  if (!Number.isFinite(lastWeekKm) || lastWeekKm <= 0) return null;
  // Round to 0.1 first, so 450.00000001 (float sums) stays 450 instead of jumping to 500.
  return Math.ceil(r1(lastWeekKm) / PACK_GOAL_STEP_KM) * PACK_GOAL_STEP_KM;
}

export interface PackWeekTotals {
  totalKm: number;
  lastWeekKm: number;
  goalKm: number | null;
  goalSource: 'default' | null;
}

/** The pack's km this plan week and last, plus the goal (both maps are km per mate). */
export function packWeekTotals(thisWeek: Map<string, number>, lastWeek: Map<string, number>): PackWeekTotals {
  const lastWeekKm = r1(sum(lastWeek));
  const goalKm = defaultPackGoalKm(lastWeekKm);
  return { totalKm: r1(sum(thisWeek)), lastWeekKm, goalKm, goalSource: goalKm == null ? null : 'default' };
}
