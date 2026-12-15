import type { createServerClient } from '@/lib/supabase/server';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

type Db = ReturnType<typeof createServerClient>;

/**
 * Who opted out of the boards (athletes.leaderboard_opt_out, migration 195: "no board shows
 * them"). Round 8, task 213: two boards (/api/groups/leaderboard, /api/club/champions) never read
 * it. A missing column (195 not pasted) means nobody can have opted out: an empty set, never an
 * error. Any other read error is thrown, so a board does not silently show opted-out people.
 */
export async function leaderboardOptOutIds(db: Db, ids?: string[]): Promise<Set<string>> {
  if (ids && !ids.length) return new Set();
  let q = db.from('athletes').select('id, leaderboard_opt_out').eq('leaderboard_opt_out', true);
  if (ids) q = q.in('id', ids);
  const { data, error } = await q;
  if (error) {
    if (isMissingColumn(error, 'leaderboard_opt_out')) return new Set();
    throw error;
  }
  return new Set(((data || []) as Array<{ id: string; leaderboard_opt_out: boolean | null }>)
    .filter((r) => r.leaderboard_opt_out === true).map((r) => String(r.id)));
}
