import type { SupabaseClient } from '@supabase/supabase-js';
import { isIsoDate } from './checkin';
import { NEWEST_MARK_FROM } from './newest-mark-from';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { readClubEnablementRows } from '@/lib/features/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { addDaysToDateStr } from '@/lib/utils';

/**
 * WHO CAME, ONE ANSWER (R6-03). A coach marks in `practice_presence`, a pack leader in `pack_attendance`, and each screen read one
 * of them only. From NEWEST_MARK_FROM on, with the switch, the newest mark made by hand decides for that person and that day. With
 * no mark by hand each screen goes on as before: the watch, or not known, never "did not come".
 *
 * Every screen reads through `newestMarks`. It only reads; each table is written where it was. Not asked here: with which pack
 * somebody ran (lib/groups/pack-history loadAttendedLanes), which only a leader's mark can say.
 */
export interface HandMark {
  present: boolean; markedBy: string | null; markedAt: string; groupLabel: string | null;
  /** The coach marked this person that day too, or only the coach did. */
  coach: boolean;
}
export interface DayMarks {
  hand: Map<string, HandMark>;
  /** Whom a pack's register has from the watch. */
  watch: Set<string>;
  /** In which packs' registers each person is that day. */
  packs: Map<string, Set<string>>;
}
export interface NewestMarks {
  /** The first day these marks answer for. A day from it on that is not in `days` has no mark at all. */
  since: string;
  days: Map<string, DayMarks>;
}
type CoachRow = { athlete_id: string; week_start: string; day: number; group_label: string | null; present: boolean; marked_by: string | null; marked_at: string };
type PackRow = { pack_id: string; session_date: string; athlete_id: string; status: string; source: string; marked_by: string | null; marked_at: string };

/**
 * The marks of the days `from`..`to` that the rule covers. null = answer as before the rule: it is off, the days are earlier, or
 * the switch or either table could not be read (half of the marks would pass for all of them).
 */
export async function newestMarks(db: SupabaseClient, from: string, to: string): Promise<NewestMarks | null> {
  const start = NEWEST_MARK_FROM;
  if (!isIsoDate(start) || to < start) return null;
  const since = from > start ? from : start;
  try {
    const { rows, failed } = await readClubEnablementRows(['attendance_newest_mark'], db);
    if (failed || !rows?.some((r) => r.enabled)) return null;
    const [coach, packs] = await Promise.all([
      fetchAllRows<CoachRow>((a, b) => db.from('practice_presence')
        .select('id, athlete_id, week_start, day, group_label, present, marked_by, marked_at')
        .gte('week_start', addDaysToDateStr(since, -6)).lte('week_start', to).order('id').range(a, b)),
      fetchAllRows<PackRow>((a, b) => db.from('pack_attendance')
        .select('id, pack_id, session_date, athlete_id, status, source, marked_by, marked_at')
        .gte('session_date', since).lte('session_date', to).order('id').range(a, b)),
    ]);
    return { since, days: mergeMarks(coach, packs, since, to) };
  } catch (err) {
    noteSwallowed('attendance.newest-mark', err);
    return null;
  }
}

/** Pure. The same moment in both: the coach's. */
export function mergeMarks(coach: CoachRow[], packs: PackRow[], since: string, to: string): Map<string, DayMarks> {
  const days = new Map<string, DayMarks>();
  const dayOf = (date: string) => {
    let d = days.get(date);
    if (!d) days.set(date, d = { hand: new Map(), watch: new Set(), packs: new Map() });
    return d;
  };
  for (const r of coach) {
    const date = addDaysToDateStr(String(r.week_start).slice(0, 10), r.day);
    if (date < since || date > to) continue;
    dayOf(date).hand.set(r.athlete_id, { present: r.present, markedBy: r.marked_by, markedAt: r.marked_at, groupLabel: r.group_label, coach: true });
  }
  for (const r of packs) {
    const date = String(r.session_date).slice(0, 10);
    if (date < since || date > to) continue;
    const d = dayOf(date);
    d.packs.set(r.athlete_id, (d.packs.get(r.athlete_id) ?? new Set<string>()).add(r.pack_id));
    if (r.source !== 'leader') { if (r.status === 'present') d.watch.add(r.athlete_id); continue; }
    const was = d.hand.get(r.athlete_id);
    if (was && Date.parse(was.markedAt) >= Date.parse(r.marked_at)) continue;
    d.hand.set(r.athlete_id, { present: r.status === 'present', markedBy: r.marked_by, markedAt: r.marked_at, groupLabel: was?.groupLabel ?? null, coach: was?.coach ?? false });
  }
  return days;
}

/** Whom the coach marked that day and no pack has in its register, of `isMember`: they belong to the pack they are in. */
function coachOnly(day: DayMarks, packId: string, isMember: (athleteId: string) => boolean): string[] {
  return [...day.hand].filter(([id, m]) => m.coach && isMember(id) && [...(day.packs.get(id) ?? [])].every((p) => p === packId)).map(([id]) => id);
}

/** The days on which the coach marked somebody of this pack. */
export function coachDays(newest: NewestMarks | null, packId: string, isMember: (athleteId: string) => boolean): string[] {
  return [...(newest?.days ?? [])].filter(([, d]) => coachOnly(d, packId, isMember).length > 0).map(([date]) => date);
}

/** One pack's stored register of a day, by the newest marks, with those of the pack whom only the coach marked. */
export function packDay<R extends { athlete_id: string; status: string }>(
  day: DayMarks | undefined, stored: R[], packId: string, isMember: (athleteId: string) => boolean,
): Array<{ athlete_id: string; status: string }> {
  if (!day) return stored;
  const status = (id: string, or: string) => { const m = day.hand.get(id); return m ? (m.present ? 'present' : 'absent') : or; };
  const here = new Set(stored.map((r) => r.athlete_id));
  return [
    ...stored.map((r) => ({ athlete_id: r.athlete_id, status: status(r.athlete_id, r.status) })),
    ...coachOnly(day, packId, isMember).filter((id) => !here.has(id)).map((id) => ({ athlete_id: id, status: status(id, 'present') })),
  ];
}
