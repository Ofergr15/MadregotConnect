import type { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { loadClubPacks, loadTrainees, seniorSeedWorkouts } from './book-server';
import { adjustInWeek, applyPaceAdjust, copyWorkout } from './coach-tools';
import { loadDecisions, loadTestBasis } from './coach-tools-server';
import { movesOf, pacedForSec } from './paced-for';
import { markBandPriced, resolveThreshold } from './day-send';
import { laneWorkouts } from './group-lane';
import { workoutWithoutPackPaces } from './pack-pace';
import { extractWorkouts } from './report';

/**
 * The club's week as one trainee's own, where the week editor starts it (B-03): the version of their pack (in none of
 * the three: the middle one, as on every screen and watch), at THEIR pace, with their pace update. The rules of "the
 * whole week from the club" (copy-week). It started at pack 1's paces, and a publish sends what is there as written.
 *
 * With no test and no pace of their group: their pack's own paces, the ones the club's week has for them. Packs that
 * are not clear: the sessions without paces, never a guess. A read that fails throws: a week is saved from this.
 */
export async function clubWeekFor(supabase: ReturnType<typeof createServerClient>, athleteId: string, club: unknown, weekStart: string): Promise<ParsedWorkout[]> {
  const [packs, group, trainees, basis, decisions] = await Promise.all([
    loadClubPacks(supabase),
    supabase.from('athletes').select('group_id').eq('id', athleteId).maybeSingle(),
    loadTrainees(supabase, [athleteId], { orThrow: true }),
    loadTestBasis(supabase, [athleteId], { orThrow: true }),
    loadDecisions(supabase, [athleteId], { orThrow: true }),
  ]);
  if (group.error) throw group.error;
  const lane = packs?.laneOf((group.data as { group_id?: string | null } | null)?.group_id) ?? 2;
  const version = laneWorkouts(club, lane);
  const asWritten = version.length ? version : extractWorkouts(club, lane);
  if (!packs) return asWritten.map(workoutWithoutPackPaces);

  const mine = resolveThreshold(basis[athleteId]?.thresholdSec, trainees[0]?.bandThresholdSec, basis[athleteId]?.source);
  if (!mine.sec) return asWritten;
  const adjust = adjustInWeek(decisions.rows, basis[athleteId]?.testDate ?? null, weekStart);
  return seniorSeedWorkouts(club, lane, packs.refs, mine.sec).map((w) => {
    if (!w.steps.length) return w;
    const copy = copyWorkout({ workout: w, sourceThresholdSec: mine.sec, targetThresholdSec: mine.sec, targetAdjust: adjust, mode: 'same' });
    // What the copy does not carry (optional, which part of the day) is the club's.
    return { ...w, ...markBandPriced([copy], mine.basis)[0]! };
  });
}

/**
 * A trainee's own week, copied into `weekStart`: the update that is in the paces comes off, and the one that is in force in that
 * week goes on, as "copy a week" to the same trainee has it. A workout that says neither what update it holds nor what it was priced
 * from (paced-for.ts) is as it was: its pace may have been typed. Read only when one does, and a read that fails throws: a week is saved from this.
 */
export async function ownWeekInto(supabase: ReturnType<typeof createServerClient>, athleteId: string, workouts: ParsedWorkout[], weekStart: string): Promise<ParsedWorkout[]> {
  const says = (w: ParsedWorkout) => !!w && Array.isArray(w.steps) && (!!w.paceAdjust || pacedForSec(w) !== null || movesOf(w) !== null);
  if (!workouts.some(says)) return workouts;
  const [trainees, basis, decisions] = await Promise.all([
    loadTrainees(supabase, [athleteId], { orThrow: true }),
    loadTestBasis(supabase, [athleteId], { orThrow: true }),
    loadDecisions(supabase, [athleteId], { orThrow: true }),
  ]);
  const { sec } = resolveThreshold(basis[athleteId]?.thresholdSec, trainees[0]?.bandThresholdSec, basis[athleteId]?.source);
  const adjust = adjustInWeek(decisions.rows, basis[athleteId]?.testDate ?? null, weekStart);
  return workouts.map((w) => (says(w) ? applyPaceAdjust(w, sec, adjust) : w));
}
