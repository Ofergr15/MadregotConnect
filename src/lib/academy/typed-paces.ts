import type { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { loadTrainees } from './book-server';
import { adjustInWeek, applyPaceAdjust, readMoves } from './coach-tools';
import { loadDecisions, loadTestBasis } from './coach-tools-server';
import { resolveThreshold } from './day-send';
import { markOf, withMoves } from './paced-for';

type Week = { workouts?: ParsedWorkout[] } | null | undefined;
const listOf = (week: unknown): ParsedWorkout[] => { const all = (week as Week)?.workouts; return Array.isArray(all) ? all.filter(Boolean) : []; };
/** A pace in it, and nothing that says where it is from. */
const bare = (w: ParsedWorkout | null | undefined): w is ParsedWorkout => !!w && !w.paceAdjust && !w.pacedFor && markOf(w.steps) !== null;

/**
 * A trainee's week as a coach saves it, whoever typed or imported its paces: a pace written today is the pace to run, so it holds
 * today's update already. Said on the workout (`paceAdjust`, `pacedFor`), the next change moves it by the difference; not said, a
 * change from -10 to -4 took another 4 off it. Not said: the threshold. A number that was typed stays that number after a new test.
 *
 * Only a workout that came with neither, and whose paces the week did not hold before (`before`: the week it is saved over). One that was
 * there gets what it said there, also when the page did not send it back, and one that said nothing stays so. No pace is changed here.
 * What cannot be read leaves the week as it came: a save does not stop for this.
 */
export async function withTypedPaces<T>(db: ReturnType<typeof createServerClient>, athleteId: string, weekStart: string, week: T, before: () => Promise<unknown[]>): Promise<T> {
  const list = (week as Week)?.workouts;
  if (!Array.isArray(list) || !list.some(bare)) return week;
  try {
    const was = (await before()).flatMap(listOf);
    const same = (w: ParsedWorkout) => { const all = was.filter((x) => markOf(x.steps) === markOf(w.steps)); return all.find((x) => x.dayOfWeek === w.dayOfWeek) ?? all[0]; };
    let now: { sec: number; adjust: ReturnType<typeof adjustInWeek> } | null = null;
    if (list.some((w) => bare(w) && !same(w))) {
      const [trainees, basis, decisions] = await Promise.all([
        loadTrainees(db, [athleteId], { orThrow: true }), loadTestBasis(db, [athleteId], { orThrow: true }), loadDecisions(db, [athleteId], { orThrow: true }),
      ]);
      const b = basis[athleteId], { sec } = resolveThreshold(b?.thresholdSec, trainees[0]?.bandThresholdSec, b?.source);
      if (trainees[0]?.isAcademy && sec) now = { sec, adjust: adjustInWeek(decisions.rows, b?.testDate ?? null, weekStart) };
    }
    return { ...week, workouts: list.map((w) => {
      if (!bare(w)) return w;
      const old = same(w);
      if (old) return { ...w, ...(old.paceAdjust ? { paceAdjust: old.paceAdjust } : {}), ...(old.pacedFor ? { pacedFor: old.pacedFor } : {}) };
      if (!now) return w;
      // The marker as an update leaves it on a workout, with these paces.
      const { paceAdjust } = applyPaceAdjust({ ...w, steps: [] }, now.sec, now.adjust);
      return withMoves({ ...w, ...(paceAdjust ? { paceAdjust } : {}) }, readMoves(w.steps, now.sec, paceAdjust));
    }) };
  } catch (e) {
    noteSwallowed('academy.typedPaces', e);
    return week;
  }
}
