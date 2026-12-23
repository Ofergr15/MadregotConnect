import type { createServerClient } from '@/lib/supabase/server';
import { invalidateRoster } from '@/lib/coach/roster-cache';
import { errCode, isMissingColumn } from '@/lib/supabase/schema-drift';

type Db = Pick<ReturnType<typeof createServerClient>, 'from'>;

/**
 * Somebody who was out is a member again: the date and the reason of the old leave go off their row (the history keeps
 * both). Called by EVERY door that can turn a removed row back on, so a later removal is never read as the old leave
 * and undone as one. Never touches a row that is out. Best effort, never throws: the caller's write already stands.
 */
export async function clearLeave(db: Db, athleteId: string | null | undefined): Promise<void> {
  if (!athleteId) return;
  try {
    const clear = (cols: Record<string, null>) => db.from('athletes').update(cols).eq('id', athleteId).neq('status', 'removed');
    let { error } = await clear({ removed_at: null, left_reason: null });
    if (isMissingColumn(error)) ({ error } = await clear({ removed_at: null })); // 458 not pasted
    invalidateRoster();
    if (error && !isMissingColumn(error)) console.error('[lifecycle] clear leave failed:', errCode(error));
  } catch (err) {
    console.error('[lifecycle] clear leave threw:', errCode(err));
  }
}
