import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { hidesPace } from '@/lib/records/board';
import { parseHiddenStats } from '@/lib/activities/hidden-stats';

/**
 * May the club see a "new personal record" card for this runner and this run?
 *
 * Every opt-out the app already has wins over the card (exposure review, PR #259):
 *  - `athletes.leaderboard_opt_out` (195): "no board shows me" — a PR card is a board entry.
 *  - `athletes.default_hidden_fields` holding `pace` (193): records are pace at a coarser
 *    grain, so the record tables already leave such a runner off (lib/records/board.ts).
 *  - The run's own share-sheet hiddenFields holding `pace`, on any twin's feed item.
 *  - The run itself marked "רק אני", on any twin's feed item.
 *  - `athletes.is_test_account` (201): a QA account is never shown to members.
 *  - `athletes.approved = false`: a pending runner's content is hidden from the feed.
 *
 * Fails CLOSED: a read that errors, throws or finds no athlete row means no card. A
 * column that is not there yet (migration not pasted) is a setting nobody can have
 * turned on, so it is dropped from the read and treated as off.
 */
const COLUMNS = ['approved', 'is_test_account', 'leaderboard_opt_out', 'default_hidden_fields'] as const;
type Col = (typeof COLUMNS)[number];

export async function personalRecordCardAllowed(
  db: SupabaseClient,
  athleteId: string,
  twinIds: string[],
): Promise<boolean> {
  try {
    let cols: Col[] = [...COLUMNS];
    let row: Partial<Record<Col, unknown>> | null = null;
    for (;;) {
      const { data, error } = await db.from('athletes').select(['id', ...cols].join(', ')).eq('id', athleteId).maybeSingle();
      if (!error) { row = (data as Partial<Record<Col, unknown>> | null) ?? null; break; }
      const missing = cols.find((c) => isMissingColumn(error, c));
      if (!missing) return false;
      cols = cols.filter((c) => c !== missing);
    }
    if (!row) return false;
    if (row.approved === false) return false;
    if (row.is_test_account === true) return false;
    if (row.leaderboard_opt_out === true) return false;
    if (hidesPace(row.default_hidden_fields)) return false;

    if (twinIds.length) {
      const { data, error } = await db.from('feed_items').select('payload, visibility').in('activity_id', twinIds);
      if (error) return false;
      for (const r of (data ?? []) as Array<{ payload?: { hiddenFields?: unknown } | null; visibility?: unknown }>) {
        if (r.visibility === 'private') return false;
        if (parseHiddenStats(r.payload?.hiddenFields).has('pace')) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}
