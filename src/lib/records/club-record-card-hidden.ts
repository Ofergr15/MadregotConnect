import { parseHiddenStats } from '@/lib/activities/hidden-stats';
import { errorCode } from '@/lib/errors/swallowed';
import type { createServerClient } from '@/lib/supabase/server';
import { hidesPace } from './board';
import { isClubRecordPayload, type CardTimesHidden, type ClubRecordPayload } from './club-record-card';

type Db = ReturnType<typeof createServerClient>;
interface RunRow { activity_id: string; payload: { hiddenFields?: unknown } | null; athlete_activities?: { athlete_id?: string; start_time?: string | null } | null }

const day = (d: string | null | undefined) => (d ? d.slice(0, 10) : null);

/**
 * The club-record cards on a feed page whose times this viewer doesn't get: pace is hidden on the run, or on every run by default,
 * also when it was hidden after the card went up. The runner keeps their own time and staff keep all. Not read = no times.
 * The one before has no run on the card, so theirs is known by its day.
 */
export async function recordTimesHidden(db: Db, rows: unknown[], viewer: { athleteId: string | null; isStaff: boolean }): Promise<Map<string, CardTimesHidden>> {
  const cards = viewer.isStaff ? [] : (rows as Array<{ id: string; payload?: unknown } | null>)
    .flatMap((r) => (r && isClubRecordPayload(r.payload) ? [{ id: r.id, p: r.payload as ClubRecordPayload }] : []));
  if (!cards.length) return new Map();
  const others = (id: string | undefined) => !!id && id !== viewer.athleteId;
  const ids = [...new Set(cards.flatMap(({ p }) => [p.athleteId, p.previous?.athleteId]).filter((id): id is string => others(id ?? undefined)))];
  const byDefault = new Set<string>();
  const runs: RunRow[] = [];
  let read = true;
  if (ids.length) {
    try {
      const [people, hidden] = await Promise.all([
        db.from('athletes').select('id, default_hidden_fields').in('id', ids),
        db.from('feed_items').select('activity_id, payload, athlete_activities!activity_id!inner(athlete_id, start_time)')
          .in('athlete_activities.athlete_id', ids).contains('payload', { hiddenFields: ['pace'] }).limit(1000),
      ]);
      if (people.error || hidden.error) throw people.error ?? hidden.error;
      for (const a of (people.data ?? []) as Array<{ id: string; default_hidden_fields?: unknown }>) if (hidesPace(a.default_hidden_fields)) byDefault.add(a.id);
      runs.push(...((hidden.data ?? []) as unknown as RunRow[]).filter((r) => parseHiddenStats(r.payload?.hiddenFields).has('pace')));
      read = runs.length < 1000;
    } catch (err) {
      console.error('Club record cards: hidden stats not read:', errorCode(err));
      read = false;
    }
  }
  const isHidden = (id: string | undefined, date: string | null | undefined, activityId?: string | null) => {
    if (id && id === viewer.athleteId) return false;
    // A card from before 24.12 does not say whose the time before was.
    if (!id || !read || byDefault.has(id)) return true;
    return runs.some((r) => (activityId ? r.activity_id === activityId : r.athlete_activities?.athlete_id === id && !!date && day(r.athlete_activities?.start_time) === day(date)));
  };
  return new Map(cards.map(({ id, p }) => [id, {
    now: isHidden(p.athleteId, p.date, p.activityId), previous: !!p.previous && isHidden(p.previous.athleteId, p.previous.date),
  }]));
}
