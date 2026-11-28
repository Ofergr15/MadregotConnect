import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Group chat mutes (migration 370). Two rules, both pinned by groupChatMutes.test.ts:
 * - Reads FAIL OPEN: a missing table (370 not pasted yet) or any error means "nobody muted", because
 *   a broken read must never silence a chat. The list says `muted: false`; the push goes out.
 * - Writes say so: `unavailable` while the table is missing (the route answers 503, the app hides nothing
 *   but tells the member muting isn't there yet).
 */
const MISSING = new Set(['42P01', 'PGRST205']);

export function isMissingTable(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return MISSING.has(err.code ?? '') || (/group_chat_mutes/.test(err.message ?? '') && /does not exist|schema cache/.test(err.message ?? ''));
}

/** Of these recipients, who muted this group. Empty on any failure. */
export async function mutedAmong(db: SupabaseClient, groupId: string, athleteIds: readonly string[]): Promise<Set<string>> {
  if (!athleteIds.length) return new Set();
  try {
    const { data, error } = await db.from('group_chat_mutes').select('athlete_id').eq('group_id', groupId).in('athlete_id', [...athleteIds]);
    if (error) return new Set();
    return new Set(((data || []) as Array<{ athlete_id: string }>).map((r) => r.athlete_id));
  } catch {
    return new Set();
  }
}

/** The groups this athlete muted. Empty on any failure. */
export async function mutedGroupsOf(db: SupabaseClient, athleteId: string | null): Promise<Set<string>> {
  if (!athleteId) return new Set();
  try {
    const { data, error } = await db.from('group_chat_mutes').select('group_id').eq('athlete_id', athleteId);
    if (error) return new Set();
    return new Set(((data || []) as Array<{ group_id: string }>).map((r) => r.group_id));
  } catch {
    return new Set();
  }
}

export type MuteWrite = 'ok' | 'unavailable' | 'failed';

export async function setMuted(db: SupabaseClient, athleteId: string, groupId: string, muted: boolean): Promise<MuteWrite> {
  const q = muted
    ? db.from('group_chat_mutes').upsert({ athlete_id: athleteId, group_id: groupId }, { onConflict: 'athlete_id,group_id', ignoreDuplicates: true })
    : db.from('group_chat_mutes').delete().eq('athlete_id', athleteId).eq('group_id', groupId);
  const { error } = await q;
  if (!error) return 'ok';
  return isMissingTable(error) ? 'unavailable' : 'failed';
}
