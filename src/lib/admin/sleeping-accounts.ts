import { isMissingTable } from '@/lib/supabase/schema-drift';

export interface SleepingAccount { id: string; email: string | null; strava_athlete_id: number | null }

/**
 * The accounts that staff joined into this one (./account-join-server.ts). They sleep, and their name and address are this person's: a deletion
 * of the account takes them along (./purge-athlete, lib/account/self-delete). Throws when it was not read: "none" has to be known.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function sleepingBehind(db: { from: (table: string) => any }, keptId: string): Promise<SleepingAccount[]> {
  const { data, error } = await db.from('account_joins').select('other_id').eq('kept_id', keptId).eq('verdict', 'joined').is('undone_at', null);
  if (error) { if (isMissingTable(error)) return []; throw error; }
  const ids = ((data ?? []) as Array<{ other_id: string | null }>).flatMap((r) => r.other_id ?? []);
  if (!ids.length) return [];
  const rows = await db.from('athletes').select('id, email, strava_athlete_id').in('id', ids);
  if (rows.error) throw rows.error;
  return (rows.data ?? []) as SleepingAccount[];
}
