import type { createServerClient } from '@/lib/supabase/server';

/**
 * A "send now" row whose people could not be read: due from now, so /api/cron/notifications sends it in its next run.
 * Throws when that could not be written either: the request then fails, and nothing is left behind that would send.
 */
export async function leaveForScanner(db: ReturnType<typeof createServerClient>, id: string): Promise<string> {
  const now = new Date().toISOString();
  const { error } = await db.from('scheduled_notifications').update({ next_run_at: now }).eq('id', id).eq('status', 'scheduled');
  if (error) throw error;
  return now;
}
