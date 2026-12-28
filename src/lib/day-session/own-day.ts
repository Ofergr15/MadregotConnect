import { errorCode } from '@/lib/errors/swallowed';
import type { createServerClient } from '@/lib/supabase/server';
import { planWeekStartOf } from '@/lib/utils';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { personalDeliveryDays } from '@/lib/garmin/push-week';

type Db = ReturnType<typeof createServerClient>;

export type KeptOwn = Array<{ athleteId: string; name: string }>;

/**
 * Of the runners a day session is about to go to, the ones who will not get it: the date is already their own (their
 * coach's workout on it, or a rest day of their own week), and the send leaves such a day alone, on Garmin and in the
 * iPhone's queue, while answering "success". The same function decides all of it.
 * A forecast: a workout their coach sends between this read and the delivery is not in it.
 * Null: it could not be read. The number is unknown, and the send still starts: the delivery reads each runner's
 * days again, and does not send to one whose days it can't read.
 */
export async function keptOwnDay(db: Db, runners: Array<{ id: string; name: string | null; garmin_auth?: unknown }>, date: string): Promise<KeptOwn | null> {
  try {
    const week = planWeekStartOf(date);
    if (!runners.length) return [];
    const rows = await fetchAllRows<{ athlete_id: string }>((from, to) => db.from('weekly_plans').select('id, athlete_id')
      .in('athlete_id', runners.map((a) => a.id)).eq('week_start_date', week).order('id').range(from, to) as never);
    const owners = new Set(rows.map((r) => r.athlete_id));
    const kept = await Promise.all(runners.filter((a) => owners.has(a.id))
      .map(async (a) => ((await personalDeliveryDays(db, a.id, week, { orThrow: true, ...(a.garmin_auth ? {} : { live: true }) })).has(date) ? [{ athleteId: a.id, name: a.name || '' }] : [])));
    return kept.flat();
  } catch (err) {
    console.error('[day-session/watch] who keeps their own day is unreadable:', errorCode(err));
    return null;
  }
}
