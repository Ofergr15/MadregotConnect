/**
 * A member with no pack reads the club's week with every pack's pace, and none of the packs' kilometres are theirs: no goal. Staff read
 * the club's numbers as before, and a week of the member's own is theirs. `noPack`: known to be in no pack on that week (not "not read").
 */
export const hasNoGoal = (o: { noPack: boolean; plan: { athlete_id?: string | null } | null | undefined; caller: { isStaff?: boolean; isSuperUser?: boolean } }): boolean =>
  o.noPack && !!o.plan && !o.plan.athlete_id && !o.caller.isStaff && !o.caller.isSuperUser;

/** Instead of the goal and the totals of that week. The totals too: every app takes `weekTotalMax`, the longest pack's, when `weekTarget` is missing. */
export const NO_GOAL = { weekTarget: null, weekTotalMin: 0, weekTotalMax: 0 } as const;
