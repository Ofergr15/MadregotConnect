// ═════════════════════════════════════════════════════════════════════════════
// ACADEMY WEEKLY REPORT — the data behind the Monday mail to the coach, shared by
// the cron (sends) and GET /api/academy/weekly-report/preview (dry run, never sends).
//
// Two anchors, on purpose (CLAUDE.md "Week starts"):
//   - compliance is the PLAN week, Sunday → Saturday (`sundayOf`): the plan's own
//     days, the same rows as the compliance table, but a day with strength before a run
//     is graded by the run (`runFigures`: there is no workout's name here to disagree with);
//   - km is the ACTIVITY week inside it, Monday → Sunday
//     (`activityWeekOfPlanWeek`), bucketed with `activityWeekStart` on the stored
//     `start_time` string — the number the trainee's watch shows.
//     `startDay` Sunday makes it the plan week itself: the preview's `week=plan`, and the
//     mail with `academy_report_sunday_week` on. Off, the mail stays on the Monday week.
// Comparing one against the other's key type-checks and silently reads 0, which is
// why both travel in the result under their own names.
// ═════════════════════════════════════════════════════════════════════════════

import { computeAcademyWeekAdherence, addDaysStr, sundayOf } from './report';
import { activityWeekOfPlanWeek, activityWeekStart, addDaysToDateStr, MONDAY_WEEK, SUNDAY_WEEK, type WeekStartDay } from '@/lib/utils';
import { isRunActivityType } from '@/lib/prs/pr-buckets';
import { createServerClient } from '@/lib/supabase/server';
import type { AcademyReportRow } from '@/lib/email';
import type { AllWorkouts } from './same-day';
import { TRACK_RULE_COLS, trackFromFormOn, type TrackRow } from './track-rule';
import { trackKeyOf, type TrackSplit, type TrackWeek } from './track-split';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { errorCode } from '@/lib/errors/swallowed';

export interface WeeklyReportRow extends AcademyReportRow {
  athleteId: string;
  kmWeek: number;
  /** The counts over every workout, when a day of the week had two. The ones above keep one a date. */
  all?: AllWorkouts;
}

export interface WeeklyReportData {
  /** Plan week (Sunday) and its Saturday. */
  weekStart: string;
  weekEnd: string;
  /** Activity week (Monday) inside it, and its Sunday. */
  kmWeekStart: string;
  kmWeekEnd: string;
  rows: WeeklyReportRow[];
  /** The same rows by track, counts only (`academy_track_from_form`). Only in the whole academy's report. */
  tracks?: TrackSplit<TrackWeek>;
}

/** The plan week the report covers: `?weekStart=` snapped to its Sunday, else the last COMPLETED plan week (Israel date). */
export function reportPlanWeek(override: string | null | undefined): string {
  return override ? sundayOf(override) : addDaysStr(sundayOf(null), -7);
}

/** The Monday-anchored activity week inside a plan week (the plan week itself for a Sunday start), inclusive both ends. */
export function kmWindowOf(planWeekStart: string, startDay: WeekStartDay = MONDAY_WEEK): { kmWeekStart: string; kmWeekEnd: string } {
  const kmWeekStart = startDay === SUNDAY_WEEK ? planWeekStart : activityWeekOfPlanWeek(planWeekStart);
  return { kmWeekStart, kmWeekEnd: addDaysToDateStr(kmWeekStart, 6) };
}

/** Run km per athlete for one activity week (start_time is wall-clock stored as UTC — compared as a string). */
export function sumRunKm(
  runs: Array<{ athlete_id: string | null; distance: number | null; start_time: string | null; activity_type?: string | null }>,
  kmWeekStart: string,
  startDay: WeekStartDay = MONDAY_WEEK,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of runs) {
    if (!r.athlete_id || !r.start_time || !isRunActivityType(r.activity_type)) continue;
    if (activityWeekStart(r.start_time, startDay) !== kmWeekStart) continue;
    out.set(r.athlete_id, (out.get(r.athlete_id) ?? 0) + (r.distance || 0) / 1000);
  }
  return out;
}

async function loadRuns(ids: string[], kmWeekStart: string, kmWeekEnd: string) {
  if (!ids.length) return [];
  const supabase = createServerClient();
  const out: Array<{ athlete_id: string | null; distance: number | null; start_time: string | null; activity_type?: string | null }> = [];
  // Paged: PostgREST caps a read at 1000 rows (the #290 bug). In one order, or a run can be on two pages or on none.
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from('athlete_activities')
      .select('athlete_id, distance, start_time, activity_type')
      .in('athlete_id', ids)
      .gte('start_time', `${kmWeekStart}T00:00:00`)
      .lt('start_time', `${addDaysToDateStr(kmWeekEnd, 1)}T00:00:00`)
      .order('id')
      .range(offset, offset + 999);
    if (error) throw error;
    out.push(...((data || []) as typeof out));
    if (!data || data.length < 1000) break;
  }
  return out;
}

/** Not read = no split, and the report is as before: it must not stop the mail. */
async function splitByTrack(rows: WeeklyReportRow[]): Promise<TrackSplit<TrackWeek> | undefined> {
  if (!rows.length) return undefined;
  try {
    const db = createServerClient();
    if (!(await trackFromFormOn(db))) return undefined;
    const people = await fetchAllRows<TrackRow & { id: string }>((from, to) => db.from('athletes')
      .select(`id, is_academy, academy_track, ${TRACK_RULE_COLS}`).eq('is_academy', true).order('id').range(from, to) as never);
    const keys = new Map(people.map((p) => [p.id, trackKeyOf(p)]));
    const none = (): TrackWeek => ({ trainees: 0, planned: 0, done: 0 });
    const out: TrackSplit<TrackWeek> = { teams: none(), online: none(), unknown: none() };
    for (const r of rows) {
      const key = keys.get(r.athleteId);
      if (!key) continue;
      out[key].trainees += 1;
      // Every workout, as in the mail's own total (mailParams).
      out[key].planned += (r.all ?? r).plannedCount;
      out[key].done += (r.all ?? r).completedCount;
    }
    return out;
  } catch (err) {
    console.error('academy weekly report: tracks not read:', errorCode(err));
    return undefined;
  }
}

export async function buildWeeklyReport(weekStart: string, opts: { onlyAthleteIds?: string[] | null; startDay?: WeekStartDay } = {}): Promise<WeeklyReportData> {
  const report = await computeAcademyWeekAdherence({ weekStart, onlyAthleteIds: opts.onlyAthleteIds ?? null, runFigures: true });
  const { kmWeekStart, kmWeekEnd } = kmWindowOf(report.weekStart, opts.startDay);
  const km = sumRunKm(await loadRuns(report.athletes.map((a) => a.athleteId), kmWeekStart, kmWeekEnd), kmWeekStart, opts.startDay);
  const rows: WeeklyReportRow[] = report.athletes.map((a) => ({
      athleteId: a.athleteId,
      name: a.name,
      completedCount: a.week.completedCount,
      plannedCount: a.week.plannedCount,
      completionRate: a.week.completionRate,
      avgScore: a.week.avgScore,
      kmWeek: Math.round((km.get(a.athleteId) ?? 0) * 10) / 10,
      ...(a.noPlan ? { noPlan: true as const } : {}),
      ...(a.week.all ? { all: a.week.all } : {}),
    }));
  // A coach's own preview has no split: over their few trainees it would say more than counts.
  const tracks = opts.onlyAthleteIds ? undefined : await splitByTrack(rows);
  return { weekStart: report.weekStart, weekEnd: report.weekEnd, kmWeekStart, kmWeekEnd, rows, ...(tracks ? { tracks } : {}) };
}

/** Why the cron would NOT mail this week (null = it would). Same order the cron checks. */
export function skipReason(data: WeeklyReportData): 'no academy athletes' | 'no planned workouts' | null {
  if (!data.rows.length) return 'no academy athletes';
  if (!data.rows.some((r) => r.plannedCount > 0)) return 'no planned workouts';
  return null;
}

/** The mail's input without the recipient, counting every workout. Never includes athleteId (not in the template). */
export function mailParams(data: WeeklyReportData): Omit<import('@/lib/email').AcademyWeeklyReportParams, 'to'> {
  return {
    weekStart: data.weekStart,
    weekEnd: data.weekEnd,
    kmWeekStart: data.kmWeekStart,
    kmWeekEnd: data.kmWeekEnd,
    rows: data.rows.map(({ athleteId: _id, all, ...r }) => (all
      ? { ...r, plannedCount: all.plannedCount, completedCount: all.completedCount, completionRate: all.completionRate, avgScore: all.avgScore }
      : r)),
    ...(data.tracks ? { tracks: data.tracks } : {}),
  };
}
