import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * The display name of the coach who signed a feedback row's `coach_reply`, or null: no reply
 * text ("טופל בלי הודעה" stamps coach_reply_by too), or an account that no longer resolves.
 * `coach_reply_by` is that coach's email — callers return this name and never the address.
 */
export async function coachReplyName(
  supabase: SupabaseClient,
  row: { coach_reply?: unknown; coach_reply_by?: unknown } | null | undefined,
): Promise<string | null> {
  if (!row?.coach_reply || typeof row.coach_reply_by !== 'string' || !row.coach_reply_by) return null;
  try {
    const { data } = await supabase.from('athletes').select('name').eq('email', row.coach_reply_by).maybeSingle();
    return (data as { name?: string | null } | null)?.name?.trim() || null;
  } catch {
    return null;
  }
}
