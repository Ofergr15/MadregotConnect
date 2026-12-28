import type { SupabaseClient } from '@supabase/supabase-js';
import { readHiddenStats } from '@/lib/activities/hidden-stats';
import { runsToLeaveOut } from '@/lib/feed/private-run';

/**
 * An earlier record is told beside a run only when the run it was set on may be told of too: of these runs of one runner, those
 * whose time this caller gets. By the shared list rule and the shared hidden-details rule; not read = not told. For a caller who is
 * neither the runner nor staff (they get everything, and nothing is read for them). One read for all the runs, and one for each.
 */
export async function runsWithToldTime(
  db: SupabaseClient, caller: Parameters<typeof runsToLeaveOut>[1], athleteId: string, runIds: string[],
): Promise<Set<string>> {
  const ids = [...new Set(runIds)];
  if (!ids.length) return new Set();
  const [leftOut, hidden] = await Promise.all([
    runsToLeaveOut(db, caller, ids.map((id) => ({ id, athlete_id: athleteId }))),
    Promise.all(ids.map((id) => readHiddenStats(db, id))),
  ]);
  return new Set(ids.filter((id, i) => !leftOut.has(id) && !hidden[i].has('pace')));
}
