import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';

/**
 * Only staff end a pause (question 93; club switch `pause_staff_only`, off). True = this member was
 * paused by staff, so a self-service door (sign-in, the pack step, the join link) must not write
 * `status: 'active'`. The switch is read only for a paused member. A switch that cannot be read keeps
 * the pause: the next try decides again, while a pause that was ended by mistake stays ended.
 */
export async function keepsPause(db: unknown, status: string | null | undefined): Promise<boolean> {
  if (status !== 'paused' && status !== 'inactive') return false;
  const { rows, failed } = await readClubEnablementRows(['pause_staff_only'], db as SupabaseClient);
  return failed || (!!rows && resolveClubScope('pause_staff_only', rows));
}
