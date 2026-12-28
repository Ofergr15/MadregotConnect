import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';

/**
 * Is the shared staff password closed (`staff_shared_password_closed`, off by default)? Only the club-wide row counts: the door is
 * one for everybody. Read again once when it was not read, and then it is as if off, with a line in the log. Never throws.
 */
export async function sharedPasswordClosed(db: SupabaseClient): Promise<boolean> {
  for (let tries = 0; tries < 2; tries++) {
    const { rows, failed } = await readClubEnablementRows(['staff_shared_password_closed'], db);
    if (!failed) return resolveClubScope('staff_shared_password_closed', rows ?? []);
  }
  console.error('[admin-login] the switch was not read; as if off');
  return false;
}
