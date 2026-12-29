/**
 * "Hide my result from the pack", for one run (docs/contracts/pack-pace-view.md). One row of app_settings for each hidden run: it is there =
 * hidden. It hides the run's pace too, the ordinary way (`hiddenFields` of its cards, ./run-pace), so the feed, the run's page, sharing and the records
 * go by it. The card remembers that it was this hide that did so: only there does showing again take it back. The runner alone writes it, and it goes with
 * the account (lib/account/stored-ids, which both deletions call); nothing in the app deletes a single run.
 *
 * When two rows of one person become one, the mark moves with the run (./merge-marks). It is looked up by the run, under whatever id: a mark
 * that did not move goes on hiding, and showing again clears it.
 */
import { hidePaceOn, showPaceOn } from '@/lib/packs/run-pace';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;
const keyOf = (athleteId: string, activityId: string) => `pack_hidden:${athleteId}:${activityId}`;
/** Keys go into the address, about 85 characters each. */
const KEYS_PER_READ = 40;
const parts = (list: string[]) => Array.from({ length: Math.ceil(list.length / KEYS_PER_READ) }, (_, i) => list.slice(i * KEYS_PER_READ, (i + 1) * KEYS_PER_READ));

/** The marks of these runs, under any person's id. Not read throws. */
async function marksOf(db: Db, activityIds: string[]): Promise<Array<{ key: string; run: string }>> {
  const asked = new Set(activityIds);
  const found = await Promise.all(parts([...asked]).map(async (ids) => {
    const { data, error } = await db.from('app_settings').select('key').or(ids.map((id) => `key.like.pack_hidden:*:${id}`).join(','));
    if (error) throw error;
    return (data ?? []) as Array<{ key: string }>;
  }));
  // Taken apart and compared whole: in a pattern `_` stands for any character.
  return found.flat().map(({ key }) => ({ key, of: key.split(':') })).filter(({ of }) => of.length === 3 && of[0] === 'pack_hidden' && asked.has(of[2])).map(({ key, of }) => ({ key, run: of[2] }));
}

/** Who of these hid one of these runs. Not read throws. */
export async function whoHidResult(db: Db, runs: Array<{ id: string; athlete_id: string }>): Promise<Set<string>> {
  const marked = new Set((await marksOf(db, runs.map((r) => r.id))).map((m) => m.run));
  return new Set(runs.filter((r) => marked.has(r.id)).map((r) => r.athlete_id));
}

/** `recordings`: the run and its copies. The mark is written first, so a failure in the middle leaves the result hidden and the next press goes on. */
export async function hideResult(db: Db, athleteId: string, activityId: string, recordings: string[]): Promise<void> {
  const at = new Date().toISOString();
  const { error } = await db.from('app_settings').upsert({ key: keyOf(athleteId, activityId), value: JSON.stringify({ v: 1, at }), updated_at: at }, { onConflict: 'key' });
  if (error) throw error;
  await hidePaceOn(db, athleteId, recordings);
}

/** `activityIds`: every run of the runner's own of that day, for one that is hidden takes out the day. The marks go last: after a failure the next press goes on. */
export async function showResult(db: Db, athleteId: string, activityIds: string[]): Promise<void> {
  await showPaceOn(db, athleteId, activityIds);
  for (const keys of parts((await marksOf(db, activityIds)).map((m) => m.key))) {
    const { error } = await db.from('app_settings').delete().in('key', keys);
    if (error) throw error;
  }
}
