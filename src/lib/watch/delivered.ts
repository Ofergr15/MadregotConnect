import { errorCode } from '@/lib/errors/swallowed';
import type { createServerClient } from '@/lib/supabase/server';

type Db = Pick<ReturnType<typeof createServerClient>, 'from'>;

/**
 * Whether anything of this plan reached a watch: the club's test of "that week was sent" (./missing, clubSent). The plan's
 * status doesn't say it: publishing to the app alone sets 'pushed' too. Nor does the record of a send, which not every
 * sender writes. null = could not be read: neither "sent" nor "not sent".
 */
export async function planDelivered(db: Db, planId: string): Promise<boolean | null> {
  const { data, error } = await db.from('workout_deliveries').select('id').eq('plan_id', planId).eq('status', 'success').limit(1);
  if (error) { console.error('[watch] deliveries of the plan not read:', errorCode(error)); return null; }
  return (data ?? []).length > 0;
}

/** What a week's badge says (messages planner), in the planner and in the history. `delivered`: as above. */
export function weekBadge(status: string | null | undefined, delivered: boolean | null): 'draft' | 'pushed' | 'partial' | 'published' | 'publishedUnknown' {
  if (status !== 'pushed' && status !== 'partial') return 'draft';
  return delivered === null ? 'publishedUnknown' : delivered ? status : 'published';
}
