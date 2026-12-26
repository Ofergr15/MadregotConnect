import type { createServerClient } from '@/lib/supabase/server';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

/**
 * Whoever turned off "members can find me" (athletes.discoverable), for this caller's search by name: they are left out, as
 * they are from the list of runners to follow. Not for staff or for themselves. Whoever follows them doesn't find them either:
 * the daily job makes every member follow every other (reconcileClubFollows), so a follow says nothing.
 * Switch `search_hides_unlisted`; off = nobody is left out, as before. A failed read throws: they asked not to be found.
 */
export async function unlistedFor(db: ReturnType<typeof createServerClient>, caller: { athleteId?: string | null; isStaff?: boolean; isSuperUser?: boolean }): Promise<Set<string>> {
  if (caller.isStaff || caller.isSuperUser || !(await clubSwitchOn('search_hides_unlisted', db))) return new Set();
  const off = await db.from('athletes').select('id').eq('discoverable', false);
  // Before migration 069 nobody could ask for it.
  if (off.error && isMissingColumn(off.error, 'discoverable')) return new Set();
  if (off.error) throw off.error;
  return new Set(((off.data || []) as Array<{ id: string }>).map((a) => a.id).filter((id) => id !== caller.athleteId));
}
