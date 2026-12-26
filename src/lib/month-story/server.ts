import type { createServerClient } from '@/lib/supabase/server';
import { isRunType } from '@/lib/activities/sport';
import { keptCopies } from '@/lib/academy/twins';
import { dueSessions, lastDayOf, monthBefore } from '@/lib/coach/month-summary';
import { computeRunnerMonth } from '@/lib/coach/runner-month';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { readShareHidden } from '@/lib/share/mask-server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { activityLocalDateStr, addDaysToDateStr, israelToday } from '@/lib/utils';
import { recordOf } from '@/lib/week-story/server';
import { MONTHS_BACK, buildMonthStory, recordsOfMonth, type MonthStory, type SentRecord } from './model';

type Db = ReturnType<typeof createServerClient>;

interface Row {
  id: string; start_time: string; distance: number; duration: number; elevation_gain: number | null; activity_type: string | null; source: string | null;
}

/** A run that synced late is told of days after it: records are looked for this long past the month, and so are the runs they are of. */
const LATE_DAYS = 7;

/** The month before the one we are in, in Israel: the last one that is over. */
export const lastMonth = (now?: Date) => monthBefore(israelToday(now).slice(0, 7));

/** One runner's own month (model.ts). The caller passes only the signed-in runner's id. Runs not read = it throws, never an empty month. */
export async function loadMonthStory(db: Db, athleteId: string, month: string, now?: Date): Promise<MonthStory | null> {
  const today = israelToday(now);
  const to = lastDayOf(month);
  let start = month;
  for (let i = 0; i < MONTHS_BACK; i++) start = monthBefore(start);
  const [rows, hidden, sent, plan] = await Promise.all([
    fetchAllRows<Row>((a, b) => db.from('athlete_activities')
      .select('id, start_time, distance, duration, elevation_gain, activity_type, source')
      .eq('athlete_id', athleteId)
      .gte('start_time', `${start}-01T00:00:00Z`).lt('start_time', `${addDaysToDateStr(to, 1 + LATE_DAYS)}T00:00:00Z`)
      .order('id').range(a, b)),
    readShareHidden(db, athleteId, { from: `${month}-01`, to }),
    sentRecords(db, athleteId, addDaysToDateStr(`${month}-01`, -1), addDaysToDateStr(to, 1 + LATE_DAYS)).catch((e) => { noteSwallowed('month-story.records', e); return null; }),
    planOf(db, athleteId, month, now).catch((e) => { noteSwallowed('month-story.plan', e); return null; }),
  ]);
  const records = sent && recordsOfMonth(sent, new Map(rows.map((r) => [r.id, activityLocalDateStr(r.start_time)])), month);
  const copies = keptCopies(rows);
  const runs = rows.filter((r) => !copies.has(r.id) && Number(r.distance) > 0 && Number(r.duration) > 0 && isRunType(r.activity_type));
  return buildMonthStory({
    month, today, hidden, records, plan,
    runs: runs.map((r) => ({ id: r.id, date: activityLocalDateStr(r.start_time), distance: Number(r.distance), duration: Number(r.duration), elevation: r.elevation_gain == null ? null : Number(r.elevation_gain) })),
  });
}

/** Every "new record" they were sent in these days. From the day before the month: a run just after midnight on the 1st is told of while it is still the day before in UTC. Not read = it throws. */
async function sentRecords(db: Db, athleteId: string, from: string, before: string): Promise<SentRecord[]> {
  const { data, error } = await db.from('scheduled_notifications').select('url, title_he, last_sent_at')
    .eq('audience_id', athleteId).eq('kind', 'record').gte('last_sent_at', `${from}T00:00:00`).lt('last_sent_at', `${before}T06:00:00`);
  if (error) throw error;
  return ((data || []) as Array<{ url: string | null; title_he: string | null; last_sent_at: string }>).flatMap((r) => {
    const one = recordOf(r);
    return one ? [{ ...one, sentAt: r.last_sent_at }] : [];
  });
}

/** Their own sessions of the month, asked for and done, by the same grading as everywhere (runner-month.ts). */
async function planOf(db: Db, athleteId: string, month: string, now?: Date): Promise<{ done: number; planned: number } | null> {
  const m = await computeRunnerMonth(db, { athleteId, month, scope: new Set([athleteId]), now });
  if (!m) return null;
  const cells = m.weeks.flatMap((x) => x.days).filter((d) => d.inMonth);
  // A run in a week that has no grade is grey, and was done.
  const ungraded = new Set(cells.filter((c) => c.kind === 'planned' && c.color === 'grey' && c.runs.length > 0).map((c) => c.date));
  const due = dueSessions(cells, m.today, ungraded);
  return due.planned ? { done: due.done, planned: due.planned } : null;
}
