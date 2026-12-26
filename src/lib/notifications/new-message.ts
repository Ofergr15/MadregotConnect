import type { SupabaseClient } from '@supabase/supabase-js';
import { u21Among } from '@/lib/academy/u21';
import { approvedForWatch } from '@/lib/watch/approved';

/**
 * Of these people, who may start to get a message they never got before: nobody under 21, nobody who waits for approval,
 * and nobody whose access was closed. Not read = nobody: a message that was not sent can still be, one that went out cannot come back.
 */
export async function openToNewMessage(db: SupabaseClient, athleteIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(athleteIds)];
  if (!ids.length) return new Set();
  try {
    const [approved, young] = await Promise.all([approvedForWatch(db, ids, { orThrow: true }), u21Among(db, ids)]);
    return new Set(ids.filter((id) => approved.has(id) && !young.has(id)));
  } catch (err) {
    console.error('[notifications] who may get a new message was not read, so nobody does:', (err as { code?: string })?.code ?? (err as Error)?.name);
    return new Set();
  }
}
