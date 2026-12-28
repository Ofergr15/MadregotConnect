import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';

/**
 * `removed_member_chat_closes`: leaving the club ends the chat session too (lib/stream/end-chat). One rule for the whole club, only the
 * club row counts. Off, or not read = everything about the chats is as it was before; not read is said in the log.
 */
export async function chatClosesOn(db: SupabaseClient): Promise<boolean> {
  try {
    const { rows, failed } = await readClubEnablementRows(['removed_member_chat_closes'], db as never);
    if (failed) console.warn('[chat] removed_member_chat_closes was not read: taken as off');
    return resolveClubScope('removed_member_chat_closes', rows ?? []);
  } catch {
    return resolveClubScope('removed_member_chat_closes', []);
  }
}
