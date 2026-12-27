import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

// `athletes.removed_at` (migration 209): the day somebody left the club. The club's numbers go by it, whatever the
// status says, so every write that takes a person out dates it and every write that brings one back clears it.

/** Somebody comes back: no leaving date any more. */
export const BACK_IN = { removed_at: null } as const;

/**
 * Somebody goes out: today, or nothing when they are out already with a date (a second removal does not move the
 * month they left). Not read: throws, before anything is written.
 */
export async function leavingDate(db: Pick<SupabaseClient, 'from'>, athleteId: string): Promise<{ removed_at?: string }> {
  const { data: was, error } = await db.from('athletes').select('status, removed_at').eq('id', athleteId).maybeSingle();
  if (error && !isMissingColumn(error)) throw error;
  return was?.status === 'removed' && was.removed_at ? {} : { removed_at: new Date().toISOString() };
}

/** The write, and once more without the date on a database that has no such column yet. */
export async function writeDated<T extends { error: unknown }>(
  values: Record<string, unknown>,
  write: (values: Record<string, unknown>) => PromiseLike<T>,
): Promise<T> {
  const first = await write(values);
  if (!('removed_at' in values) || !isMissingColumn(first.error, 'removed_at')) return first;
  const rest = { ...values };
  delete rest.removed_at;
  return write(rest);
}
