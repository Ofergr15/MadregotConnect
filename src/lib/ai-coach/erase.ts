import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { AI_COACH_CONSENT_TABLE, AI_COACH_MESSAGES_TABLE } from './limits';

/**
 * Delete a member's AI coach chat and consent, at once: the account is going (their own deletion, an admin's removal).
 * Both tables cascade from `athletes`, but only a hard delete fires that; a self-delete anonymises the row and an
 * admin's soft remove keeps it. Migration 423 missing = nothing to delete. Returns the failures.
 */
export async function eraseCoachChat(db: SupabaseClient, athleteId: string): Promise<string[]> {
  const failed: string[] = [];
  // Consent first: without it no new question is accepted while the rest goes.
  for (const table of [AI_COACH_CONSENT_TABLE, AI_COACH_MESSAGES_TABLE]) {
    const { error } = await db.from(table).delete().eq('athlete_id', athleteId);
    if (error && !isMissingTable(error)) failed.push(`${table}: ${error.message}`);
  }
  return failed;
}
