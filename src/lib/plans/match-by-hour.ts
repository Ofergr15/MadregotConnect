import type { createServerClient } from '@/lib/supabase/server';
import { CLUB_SCOPE_ID, resolveClubScope } from '@/lib/features/flags';
import { enablementRows } from '@/lib/features/server';
import { israelToday } from '@/lib/utils';

/**
 * `match_by_hour` (item 143, off): the day it was turned on, or null: off, or not read. Every sync matches all of a runner's
 * weeks again, so only a week that begins after that day is matched by the hour too: the scores people have seen stay.
 */
export async function matchByHourSince(db: ReturnType<typeof createServerClient>): Promise<string | null> {
  try {
    const rows = (await enablementRows('match_by_hour', db)) ?? [];
    if (!resolveClubScope('match_by_hour', rows)) return null;
    const at = Date.parse(rows.find((r) => r.scope_type === 'club' && r.scope_id === CLUB_SCOPE_ID)?.set_at ?? '');
    return Number.isNaN(at) ? null : israelToday(new Date(at));
  } catch { return null; }
}

export const speaks = (since: string | null, weekStart: string): boolean => !!since && weekStart > since;
