import type { createServerClient } from '@/lib/supabase/server';
import { DATA_FEED_COLUMNS, type FeedRow } from '@/lib/academy/data-feed';
import { shiftDate } from '@/lib/academy/load';
import { BACKFILL_DAYS, HEAVY_COLUMNS, PAGE, loadTestsFor, readAll, readNights } from '@/lib/academy/load-server';
import { errorCode } from '@/lib/errors/swallowed';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { israelToday } from '@/lib/utils';
import { buildOwnForm, type OwnForm } from './form';
import { ownFormRows, touchedByStrava, type OwnRunRow, type OwnTest } from './form-loads';

type Db = ReturnType<typeof createServerClient>;

/**
 * One academy runner's own form (form.ts), of what did not come from Strava (form-loads.ts). null = not in the academy: no form, and
 * no word about it. The caller passes only the signed-in runner's id. What was not read is `unread`: the other numbers of the answer
 * do not fail with it. Worked out in memory: nothing is stored.
 */
export async function loadOwnForm(db: Db, athleteId: string, now?: Date): Promise<OwnForm | null> {
  const today = israelToday(now);
  try {
    const me = await academyRow(db, athleteId);
    if (!me.is_academy) return null;
    const since = shiftDate(today, -BACKFILL_DAYS);
    let nightsUnread = false;
    const [runs, tests, nights] = await Promise.all([
      readAll<OwnRunRow>((a, b) => db.from('athlete_activities').select(`${HEAVY_COLUMNS}, garmin_activity_id, strava_activity_id`)
        .eq('athlete_id', athleteId).gte('start_time', `${since}T00:00:00Z`)
        .order('start_time', { ascending: true }).order('id', { ascending: true }).range(a, b) as never, PAGE),
      ownTests(db, athleteId),
      readNights(db, [athleteId], shiftDate(since, -30), () => { nightsUnread = true; }),
    ]);
    if (runs.error) throw runs.error;
    if (nightsUnread) return { status: 'unread' };
    const { rows, leftOut } = ownFormRows({ runs: runs.data, tests, nights: nights.get(athleteId) ?? [], today });
    return buildOwnForm({ rows, stravaOnly: leftOut, today, feed: me, pending: 0, now: now?.getTime() });
  } catch (error) {
    console.error('[load-sleep] form not read:', errorCode(error));
    return { status: 'unread' };
  }
}

/** The tests the loads stand on, each with whether it was taken from a run that Strava brought. A run that is gone counts as one. */
async function ownTests(db: Db, athleteId: string): Promise<OwnTest[]> {
  let unread = false;
  const [byAthlete, linked] = await Promise.all([
    loadTestsFor(db, [athleteId], () => { unread = true; }),
    db.from('academy_tests').select('test_date, activity_id').eq('athlete_id', athleteId).not('activity_id', 'is', null),
  ]);
  if (linked.error && !isMissingTable(linked.error)) throw linked.error;
  if (unread) throw new Error('tests not read');
  const from = (linked.data ?? []) as Array<{ test_date: string; activity_id: string | number }>;
  const clean = new Set<string>();
  if (from.length) {
    const { data, error } = await db.from('athlete_activities').select('id, source, garmin_activity_id, strava_activity_id')
      .eq('athlete_id', athleteId).in('id', [...new Set(from.map((t) => String(t.activity_id)))]);
    if (error) throw error;
    for (const r of (data ?? []) as unknown as OwnRunRow[]) if (!touchedByStrava(r)) clean.add(String(r.id));
  }
  const strava = new Set(from.filter((t) => !clean.has(String(t.activity_id))).map((t) => String(t.test_date).slice(0, 10)));
  return (byAthlete[athleteId] ?? []).map((t) => ({ ...t, strava: strava.has(t.date) }));
}

async function academyRow(db: Db, athleteId: string): Promise<FeedRow & { is_academy?: boolean | null }> {
  const read = (columns: string) => db.from('athletes').select(columns).eq('id', athleteId).maybeSingle();
  let { data, error } = await read(`is_academy, ${DATA_FEED_COLUMNS}`);
  if (error && isMissingColumn(error)) ({ data, error } = await read('is_academy'));
  if (error) throw error;
  return (data ?? {}) as unknown as FeedRow & { is_academy?: boolean | null };
}
