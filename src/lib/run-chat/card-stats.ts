import type { SupabaseClient } from '@supabase/supabase-js';
import { parseHiddenStats } from '@/lib/activities/hidden-stats';
import type { RunSummaryPayload } from './attachments';

/** The figures a run card can leave out. */
export type CardStat = 'pace' | 'heart_rate';
export const CARD_STATS: readonly CardStat[] = ['pace', 'heart_rate'];

/**
 * What the runner chose for this run (lib/activities/hidden-stats), for a card in the chat. The card is one message for
 * everybody in it, so what is left out is in nobody's copy; GET /api/run-chat/laps gives it to whoever may see it.
 * null = not read: a new card then leaves both out (`CARD_STATS`), and one already written is not touched.
 */
export async function cardHidden(db: SupabaseClient, activityId: string): Promise<CardStat[] | null> {
  try {
    const { data, error } = await db.from('feed_items').select('payload').eq('activity_id', activityId).limit(1);
    if (error) return null;
    const hidden = parseHiddenStats((data?.[0] as { payload?: { hiddenFields?: unknown } | null } | undefined)?.payload?.hiddenFields);
    return CARD_STATS.filter((k) => hidden.has(k));
  } catch {
    return null;
  }
}

/** The run of a card without what is hidden. Distance and time stay, as on the run page. */
export function withoutHidden<T extends Partial<RunSummaryPayload>>(run: T, hidden: readonly CardStat[]): T {
  return {
    ...run,
    ...(hidden.includes('pace') ? { pace: null, pace_s_per_km: null } : {}),
    ...(hidden.includes('heart_rate') ? { average_hr: null, max_hr: null } : {}),
  };
}
