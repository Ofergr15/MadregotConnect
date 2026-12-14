/**
 * A youth privacy guard's switch (S5, 14.12): club scope, default off. When the flag read cannot answer
 * (enablements table missing, or the read throws) the guard counts as ON — it fails closed. A guard only
 * ever narrows what a youth's data reaches, so "on" is the private answer.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { enablementRows } from '@/lib/features/server';
import { resolveClubScope, type FeatureKey } from '@/lib/features/flags';

export async function youthGuardOn(db: SupabaseClient, key: FeatureKey): Promise<boolean> {
  try {
    const rows = await enablementRows(key, db as never);
    return rows ? resolveClubScope(key, rows) : true;
  } catch {
    return true;
  }
}
