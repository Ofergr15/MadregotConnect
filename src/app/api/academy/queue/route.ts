import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { visibleTraineeIds } from '@/lib/academy/pairing-server';
import { computeAcademyWeekAdherence, sundayOf, addDaysStr, type AcademyWeekReport } from '@/lib/academy/report';
import { readLastWords } from '@/lib/academy/last-words-server';
import { resolveClubScope } from '@/lib/features/flags';
import { isFeatureEnabled, readClubEnablementRows } from '@/lib/features/server';
import { isMissingFeedbackTable } from '@/lib/academy/feedback';
import { buildQueue, reviewKey, type FlaggedRun } from '@/lib/academy/queue';
import { activityLocalDateStr, israelToday } from '@/lib/utils';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/queue?weekStart=YYYY-MM-DD → the mentor's queue for that week.
 *
 * Staff only, and unlike the feedback route there is no self-view to fall back to:
 * this answers "of the twenty, whose week do I open first", which is a question
 * only a mentor has. A trainee's version of this week is the feedback they receive.
 *
 * Two reads, not forty: the whole week's adherence in one pass, and the whole
 * week's feedback in one query. Asking per trainee — which is all the existing
 * feedback GET can do, since it requires an athleteId — would be a request per
 * name, and a queue that loads slower than the list it replaces does not get used.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    // "Whose week do I open first" — of MY trainees, for a coach.
    const visible = await visibleTraineeIds(caller, request, { orThrow: true });

    const { searchParams } = new URL(request.url);
    const weekStart = sundayOf(searchParams.get('weekStart'));
    const weekEnd = addDaysStr(weekStart, 6);

    // `withExecution` because the queue prints the same accuracy the trainee sees
    // on the run itself — two surfaces disagreeing about one workout is the
    // failure this whole feature exists to end.
    const full = await computeAcademyWeekAdherence({ weekStart, withExecution: true });
    const report = visible ? { ...full, athletes: full.athletes.filter((a) => visible.has(a.athleteId)) } : full;

    const supabase = createServerClient();
    const { data, error } = await supabase
      .from('academy_workout_feedback')
      .select('athlete_id, workout_date, activity_id')
      .gte('workout_date', weekStart)
      .lte('workout_date', weekEnd);

    // Migration 103 is applied by hand. Until it is, every row reads as unreviewed —
    // which is TRUE: a club with no feedback table has reviewed nothing. Any other
    // error is a real failure and says so, because silently sorting a queue wrong is
    // worse than not showing it.
    if (error && !isMissingFeedbackTable(error)) {
      return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    }
    const unmigrated = !!error;
    const reviewed = new Set(
      (data ?? []).map((r: { athlete_id: string; workout_date: string; activity_id: string | null }) =>
        reviewKey(r.athlete_id, r.workout_date, r.activity_id)),
    );

    // Not read: the queue still answers, with a mark that nobody was lifted for a report.
    const flagged = await flaggedSessions(supabase, report.athletes.map((a) => a.athleteId), weekStart, weekEnd)
      .catch((err: unknown) => { console.error('Academy queue: the reports on the runs were not read:', errorCode(err)); return null; });
    const withoutPlan = await runsWithoutPlanOn(caller.athleteId, supabase);
    return NextResponse.json({
      ...buildQueue(report, reviewed, { today: israelToday(), flagged: flagged ?? [], staffWroteOn: await staffWroteOn(supabase, report), ...(withoutPlan ? { withoutPlan } : {}) }), unmigrated,
      ...(flagged ? {} : { reportsUnread: true }),
    });
  } catch (error: any) {
    console.error('Academy queue error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to build the queue'), { status: 500 });
  }
}

/** Switch `coach_runs_without_plan`, for this caller. Not known is off. */
async function runsWithoutPlanOn(athleteId: string | null, supabase: ReturnType<typeof createServerClient>): Promise<boolean> {
  try { return await isFeatureEnabled('coach_runs_without_plan', athleteId, supabase); } catch { return false; }
}

/**
 * R9-06, `academy_queue_message_counts` (off = undefined, the chat is not read): the day each trainee who missed a session
 * last heard from their staff in the thread. Lines the app wrote do not count. The chat not read = nobody is taken off.
 */
async function staffWroteOn(supabase: ReturnType<typeof createServerClient>, report: AcademyWeekReport): Promise<Map<string, string> | undefined> {
  const { rows, failed } = await readClubEnablementRows(['academy_queue_message_counts'], supabase);
  if (failed || !resolveClubScope('academy_queue_message_counts', rows ?? [])) return undefined;
  const today = israelToday();
  const missed = report.athletes.filter((a) => [...a.week.workouts, ...(a.week.sameDay ?? [])].some((w) => !w.completed && w.date < today)).map((a) => a.athleteId);
  const words = await readLastWords(missed);
  return new Map([...words].flatMap(([id, w]) => (w.staffAt ? [[id, israelToday(new Date(w.staffAt))] as const] : [])));
}

/**
 * The week's runs whose post-run report carries pain, a comment or a
 * request for feedback (launch N11) — those go first in the queue. Throws when a read fails:
 * the caller says so.
 */
async function flaggedSessions(
  supabase: ReturnType<typeof createServerClient>,
  athleteIds: string[],
  weekStart: string,
  weekEnd: string,
): Promise<FlaggedRun[]> {
  const out: FlaggedRun[] = [];
  if (!athleteIds.length) return out;
  // Paged: an old `weekStart` reads every report since, not one week of them.
  const fb = await fetchAllRows<{ athlete_id: string; garmin_activity_id: number | null; pain: boolean | null; comment: string | null; wants_feedback: boolean | null }>((from, to) => supabase
    .from('workout_feedback')
    .select('athlete_id, garmin_activity_id, pain, comment, wants_feedback')
    .in('athlete_id', athleteIds)
    .gte('created_at', `${weekStart}T00:00:00Z`)
    .order('id')
    .range(from, to));
  const rows = fb
    .filter((r) => r.garmin_activity_id && (r.pain || r.wants_feedback || (r.comment || '').trim()));
  if (!rows.length) return out;
  const { data: acts, error: actsError } = await supabase
    .from('athlete_activities')
    .select('id, athlete_id, garmin_activity_id, start_time')
    .in('garmin_activity_id', rows.map((r) => r.garmin_activity_id as number));
  if (actsError) throw actsError;
  const runOf = new Map(((acts || []) as Array<{ id: string; athlete_id: string; garmin_activity_id: number; start_time: string }>)
    .map((a) => [`${a.athlete_id}|${a.garmin_activity_id}`, { activityId: a.id, date: activityLocalDateStr(a.start_time) }]));
  for (const r of rows) {
    const run = runOf.get(`${r.athlete_id}|${r.garmin_activity_id}`);
    if (run && run.date >= weekStart && run.date <= weekEnd) out.push({ athleteId: r.athlete_id, ...run });
  }
  return out;
}
