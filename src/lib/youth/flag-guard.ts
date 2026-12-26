/**
 * A youth privacy guard's switch (S5, 14.12): club scope, default off. When the flag read cannot answer
 * (enablements table missing, or the read throws) the guard counts as ON — it fails closed. A guard only
 * ever narrows what a youth's data reaches, so "on" is the private answer.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { enablementRows, readEnablementRows } from '@/lib/features/server';
import { resolveClubScope, type FeatureKey } from '@/lib/features/flags';

export async function youthGuardOn(db: SupabaseClient, key: FeatureKey): Promise<boolean> {
  try {
    const rows = await enablementRows(key, db as never);
    return rows ? resolveClubScope(key, rows) : true;
  } catch {
    return true;
  }
}

/**
 * `youth_no_ai` for a step that would reach a model. 'unread' = the switch was not read (an error, a time limit): the step is
 * refused, for everybody, for whom it is on is not known. A table that is not there yet counts as on, as above.
 */
export async function youthNoAi(db: SupabaseClient): Promise<'on' | 'off' | 'unread'> {
  try {
    const { rows, failed } = await readEnablementRows(['youth_no_ai'], db as never);
    if (failed) return 'unread';
    return !rows || resolveClubScope('youth_no_ai', rows) ? 'on' : 'off';
  } catch {
    return 'unread';
  }
}
