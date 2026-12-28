import { packKeyReader } from '@/lib/plans/pack-key';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import { errorCode } from '@/lib/errors/swallowed';
import { packOn, readPackHistory, type PackHistoryRow } from './pack-history';

/** Which pack a runner was in on a day (athlete_pack_history): `packOn`, for many runners. */
export interface PackHistory {
  groupOn: (who: { id: string; group_id?: string | null }, date: string) => string | null;
  rows: PackHistoryRow[];
  /** Why the history was not read, or null. With it `groupOn` is today's pack, and nothing may be graded by it. */
  error: unknown;
}

/**
 * The pack moves of these runners. Nobody moved, or the table is not there yet: everybody's pack of today, as before.
 * Read in pages: one answer stops at 1,000 rows without a word, and whoever fell off would be graded by the new pack.
 */
export async function loadPackMoves(db: ReturnType<typeof createServerClient>, athleteIds: string[]): Promise<PackHistory> {
  let rows: PackHistoryRow[] = [];
  let error: unknown = null;
  if (athleteIds.length) {
    try {
      rows = await fetchAllRows<PackHistoryRow>((from, to) => db.from('athlete_pack_history')
        .select('id, athlete_id, group_id, from_date, created_at').in('athlete_id', athleteIds).order('id').range(from, to));
    } catch (e) {
      if (!isSchemaMissing(e)) error = e ?? new Error('the pack history was not read');
      if (error) console.error('the pack history was not read:', errorCode(e));
    }
  }
  const of = new Map<string, PackHistoryRow[]>();
  for (const r of rows) of.set(r.athlete_id, [...(of.get(r.athlete_id) ?? []), r]);
  return {
    rows, error,
    groupOn: (who, date) => packOn(of.get(who.id) ?? [], who.group_id ?? null, date),
  };
}

/**
 * The pack (0-2) whose paces a run of this runner is graded by on its own screens, by the run's day: the paces its watch
 * got then. With no pack it is the middle one. Null when the packs, the runner or their moves could not be read: the
 * screen opens, and nothing on it is graded, because the pack we would name may be another one.
 */
export async function packIndexOn(db: ReturnType<typeof createServerClient>, athleteId: string): Promise<((date: string) => 0 | 1 | 2) | null> {
  const [key, runner, rows] = await Promise.all([
    packKeyReader(db).catch(() => null),
    db.from('athletes').select('group_id').eq('id', athleteId).maybeSingle(),
    readPackHistory(db, [athleteId], { orThrow: true }).catch(() => null), // one runner's moves: never a second page
  ]);
  if (!key || runner.error || !rows) return null;
  const now = (runner.data as { group_id?: string | null } | null)?.group_id ?? null;
  return (date) => ({ group1: 0, group2: 1, group3: 2 } as const)[key(packOn(rows, now, date.slice(0, 10)))];
}
