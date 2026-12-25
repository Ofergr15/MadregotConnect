import type { createServerClient } from '@/lib/supabase/server';
import { planWeekStartOf } from '@/lib/utils';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { personalDeliveryDays } from '@/lib/garmin/push-week';

type Db = ReturnType<typeof createServerClient>;

export type KeptOwn = Array<{ athleteId: string; name: string }>;

/**
 * Of the Garmin runners a day session is about to go to, the ones who will not get it: the date is already their
 * own (their coach's workout on it, or a rest day of their own week), and push-week leaves such a day on
 * Garmin alone while answering "success". The same function decides both. Apple has no such rule.
 * A forecast: a workout their coach sends between this read and the delivery is not in it.
 * Null: it could not be read. The number is unknown, and the send still starts: the delivery reads each runner's
 * days again, and does not send to one whose days it can't read.
 */
export async function keptOwnDay(db: Db, garminRunners: Array<{ id: string; name: string | null }>, date: string): Promise<KeptOwn | null> {
  try {
    const week = planWeekStartOf(date);
    if (!garminRunners.length) return [];
    const rows = await fetchAllRows<{ athlete_id: string }>((from, to) => db.from('weekly_plans').select('id, athlete_id')
      .in('athlete_id', garminRunners.map((a) => a.id)).eq('week_start_date', week).order('id').range(from, to) as never);
    const owners = new Set(rows.map((r) => r.athlete_id));
    const kept = await Promise.all(garminRunners.filter((a) => owners.has(a.id))
      .map(async (a) => ((await personalDeliveryDays(db, a.id, week, { orThrow: true })).has(date) ? [{ athleteId: a.id, name: a.name || '' }] : [])));
    return kept.flat();
  } catch (err) {
    console.error('[day-session/watch] who keeps their own day is unreadable:', err instanceof Error ? err.message : (err as { code?: string })?.code ?? '');
    return null;
  }
}
