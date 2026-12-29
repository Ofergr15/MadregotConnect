import type { ParsedWorkout } from '@/lib/ai/types';
import type { PackHistory } from '@/lib/groups/pack-moves';
import { addDaysToDateStr } from '@/lib/utils';
import type { ShownPacks } from './book-server';
import { lanesDiffer, laneWorkouts, type Lane } from './group-lane';
import { workoutWithoutPackPaces } from './pack-pace';
import { buildPlannedWorkout, plannedMidpointMetres } from './adherence';
import { extractWorkouts, plannedForWeek } from './report';
import { secondWorkouts } from './same-day';

export interface PackWeek {
  workouts: ParsedWorkout[];
  /** The packs run different things and nobody knows which pack is which: what was run is shown, nothing is graded. */
  noGrade: boolean;
  /** With `noGrade`: how many km are planned also depends on the pack (forty minutes at whose pace?), so no share of them either. */
  noKmShare: boolean;
}

/** Planned metres, the same for whoever runs it when it equals another pack's: both workouts of a day the club's week tells apart. */
const metres = (workouts: ParsedWorkout[], weekStart: string) => {
  const others = secondWorkouts(workouts, weekStart, { own: false, runs: [] })?.others ?? [];
  return plannedMidpointMetres([...plannedForWeek(workouts, weekStart).planned, ...others.map((o) => buildPlannedWorkout(o.raw, o.date))].filter((p) => !p.optional));
};

/**
 * The club's week as the watch of a runner in this group has it, for the staff screens: their pack by its goal
 * (`versionOf`), and that pack's own paces also out of a week kept as one list, which has pack 1's on top.
 * One reader for each answer: a week is worked out once for each pack, not once for each runner.
 */
export function packWeekReader(packs: ShownPacks): (club: unknown, groupId: string | null | undefined, weekStart: string) => PackWeek {
  const differs = new Map<unknown, boolean>();
  const weeks = new Map<unknown, Map<Lane, PackWeek>>();
  return (club, groupId, weekStart) => {
    if (!club) return { workouts: [], noGrade: false, noKmShare: false };
    if (!differs.has(club)) differs.set(club, lanesDiffer(club));
    const lane = packs.versionOf(groupId);
    const byLane = weeks.get(club) ?? new Map<Lane, PackWeek>();
    weeks.set(club, byLane);
    let week = byLane.get(lane);
    if (!week) {
      const stored = extractWorkouts(club, lane);
      const oneList = Array.isArray((club as { workouts?: unknown }).workouts);
      if (differs.get(club) && !packs.refs) {
        const workouts = stored.map(workoutWithoutPackPaces);
        const km = metres(workouts, weekStart);
        week = { workouts, noGrade: true, noKmShare: ([1, 2, 3] as const).some((l) => metres(laneWorkouts(club, l), weekStart) !== km) };
      } else {
        week = { workouts: differs.get(club) && oneList ? laneWorkouts({ workouts: stored }, lane) : stored, noGrade: false, noKmShare: false };
      }
      byLane.set(lane, week);
    }
    return week;
  };
}

/**
 * One club week of one runner, each day in the pack they were in that day: a move counts from its own day on, as in the
 * move itself (lib/groups/pack-move.ts sends the days from it on, and the feed grades a run by the pack of its day).
 */
export function runnerWeekReader(packs: ShownPacks, history: PackHistory): (club: unknown, who: { id: string; group_id?: string | null }, weekStart: string) => PackWeek {
  const read = packWeekReader(history.error ? { ...packs, refs: null } : packs);
  return (club, who, weekStart) => {
    const groups = Array.from({ length: 7 }, (_, dow) => history.groupOn(who, addDaysToDateStr(weekStart, dow)));
    if (groups.every((g) => g === groups[0])) return read(club, groups[0], weekStart);
    const days = groups.map((g) => read(club, g, weekStart));
    return {
      workouts: days.flatMap((week, dow) => week.workouts.filter((w) => w.dayOfWeek === dow)),
      noGrade: days.some((d) => d.noGrade),
      noKmShare: days.some((d) => d.noKmShare),
    };
  };
}
