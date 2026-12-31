import { loadTraineeWeeks, loadTrainees } from '@/lib/academy/book-server';
import { adjustInWeek, copyWeek } from '@/lib/academy/coach-tools';
import { loadDecisions, loadTestBasis } from '@/lib/academy/coach-tools-server';
import { markBandPriced, resolveThreshold } from '@/lib/academy/day-send';
import type { createServerClient } from '@/lib/supabase/server';
import { partsFreed, saveDraft, type VersionRow } from './server';

type Db = ReturnType<typeof createServerClient>;

/**
 * Another trainee's week as this trainee's DRAFT (switch `group_weeks`): the paces are this trainee's, by the same rule as a copy that is
 * sent (api/academy/copy-week). Nothing is published or sent. Null = the other one has no week of their own then. `over`, `out`: as in
 * saveDraft. `paced: false` = this trainee has no pace of their own to go by, so some workouts came without paces. Throws when not read.
 */
export async function copyFromTrainee(db: Db, week: string, by: string, who: string, from: { athleteId: string; week: string }, over?: string, out?: string): Promise<(VersionRow & { paced: boolean; partsFree?: true }) | null> {
  const ids = [from.athleteId, who];
  const [source, trainees, basis, decisions] = await Promise.all([
    loadTraineeWeeks(db, [from.athleteId], from.week, { orThrow: true, skipTakenBack: true }),
    loadTrainees(db, ids, { orThrow: true }), loadTestBasis(db, ids, { orThrow: true }), loadDecisions(db, ids, { orThrow: true }),
  ]);
  const theirs = source[from.athleteId];
  if (!theirs?.planId || !theirs.workouts.length) return null;
  const priced = (id: string) => resolveThreshold(basis[id]?.thresholdSec, trainees.find((t) => t.id === id)?.bandThresholdSec, basis[id]?.source);
  const target = priced(who);
  const copied = copyWeek({
    workouts: theirs.workouts, sourceThresholdSec: priced(from.athleteId).sec, targetThresholdSec: target.sec,
    targetAdjust: adjustInWeek(decisions.rows.filter((d) => d.athleteId === who), basis[who]?.testDate ?? null, week), sameTrainee: false, mode: 'same',
  });
  const body = { workouts: markBandPriced(copied, target.basis) };
  const free = await partsFreed(db, week, body, who);
  const draft = await saveDraft(db, week, free ?? body, by, who, undefined, true, over, out);
  return { ...draft, paced: copied.every((c) => c.paced), ...(free ? { partsFree: true as const } : {}) };
}
