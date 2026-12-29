/**
 * GET /api/academy/coach-today[?scope=coach]
 *
 * The academy coach's Management page: every trainee the caller may coach, with
 * today's planned workout and whether it was done, the last seven days, this week's
 * km, the last feel, and the reasons to look (missed in a row, pain, asked for a
 * reply, off plan) — plus the recent runs and feedback as one list. See
 * lib/academy/coach-today.ts for the rules.
 *
 * Scoped exactly like /api/academy/coach-tools: `visibleTraineeIds` (a coach sees
 * their own trainees; a manager everyone, or their own with `?scope=coach`).
 *
 * Feedback is read directly from `workout_feedback` and is NOT marked read —
 * GET /api/workout-feedback does that, and a dashboard must not clear a coach's
 * unread state just by being opened.
 */
import { settled } from '@/lib/athletes/away';
import { awayById, readAway } from '@/lib/athletes/away-server';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { visibleTraineeIds } from '@/lib/academy/pairing-server';
import { allAcademyTraineeIds } from '@/lib/academy/book-server';
import { computeAcademyWeekAdherence } from '@/lib/academy/report';
import { PlanNotRead } from '@/lib/plans/given-plan';
import { dayReportOf, NOT_DAY_REPORT_OR } from '@/lib/feedback/day-report';
import { buildCoachBoard, type FeedbackRow, type CoachTodayPart } from '@/lib/academy/coach-today';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { backOn } from '@/lib/coach/attention';
import { isFeatureEnabled } from '@/lib/features/server';
import { monitoredTrainees } from '@/lib/academy/monitoring-server';
import type { PainReportRow, TraineeReportRow } from '@/lib/academy/monitoring';
import { loadNoDataIds } from '@/lib/academy/no-data-server';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { MISSED_STREAK_FEATURE, missedForScreen } from '@/lib/academy/missed-streak-server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const FEEDBACK_COLS = 'athlete_id, garmin_activity_id, created_at, feel, difficulty, pain, pain_detail, wants_feedback, comment, coach_reply';

export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }
    const supabase = createServerClient();
    const visible = await visibleTraineeIds(caller, request, { orThrow: true });
    const ids = visible === null ? await allAcademyTraineeIds(supabase) : [...visible];
    if (!ids.length) return NextResponse.json({ today: israelToday(), trainees: [], events: [] });

    const today = israelToday();
    const noDataP = loadNoDataIds(supabase, ids, today);
    const thisWeek = planWeekStartOf(today);
    const lastWeek = addDaysToDateStr(thisWeek, -7);
    // On the week's last day "tomorrow" is the next plan week.
    const nextWeek = addDaysToDateStr(today, 1) > addDaysToDateStr(thisWeek, 6) ? addDaysToDateStr(thisWeek, 7) : null;

    // This week is the board; the two beside it only add to it, so either may be missing and is then named.
    const missing: CoachTodayPart[] = [];
    const lost = (part: CoachTodayPart, err: unknown) => { console.error(`coach-today: ${part} not read:`, errorCode(err)); missing.push(part); };
    const beside = (part: CoachTodayPart, weekStart: string) => computeAcademyWeekAdherence({ weekStart, onlyAthleteIds: ids, showSecond: true, unread: 'mark' })
      // One trainee's week there not read: the others keep theirs, and the part is named all the same.
      .then((r) => { if (r.athletes.some((a) => a.notRead)) lost(part, new PlanNotRead()); return r; })
      .catch((err: unknown) => { lost(part, err); return null; });
    /** A list that only adds to the board: [] when it is not there yet, [] and named when the read failed. */
    const listOf = <T>(part: CoachTodayPart, res: { data: unknown; error: unknown }): T[] => {
      if (res.error && !isSchemaMissing(res.error)) lost(part, res.error);
      return res.error ? [] : ((res.data ?? []) as T[]);
    };

    // Switch `academy_missed_streak`: undefined = off, and nothing of it is read or answered.
    const missedP = isFeatureEnabled(MISSED_STREAK_FEATURE, caller.athleteId, supabase)
      .then((on) => (on ? missedForScreen(supabase, ids, today) : undefined))
      .catch((err: unknown) => { lost('missed', err); return null; });

    // Switch `coach_runs_without_plan`: not known is off.
    const withoutPlanP = isFeatureEnabled('coach_runs_without_plan', caller.athleteId, supabase).catch(() => false);

    const [current, previous, upcoming, feedback, people, monitoring, awayRows, missed] = await Promise.all([
      // Execution only where the board prints a score: this week (today's ring).
      computeAcademyWeekAdherence({ weekStart: thisWeek, onlyAthleteIds: ids, withExecution: true, showSecond: true, unread: 'mark' }),
      beside('lastWeek', lastWeek),
      nextWeek ? beside('nextWeek', nextWeek) : Promise.resolve(null),
      supabase
        .from('workout_feedback')
        .select(FEEDBACK_COLS)
        .in('athlete_id', ids)
        .gte('created_at', `${addDaysToDateStr(today, -7)}T00:00:00Z`)
        .or(NOT_DAY_REPORT_OR)
        // "I did not run today" is no answer about a run: it would stand over the last one, and look like one among the events.
        .then((res) => listOf<FeedbackRow & { garmin_activity_id: number | null }>('feedback', res)
          .filter((f) => !dayReportOf({ run: f.garmin_activity_id, comment: f.comment }))),
      // Photo and phone for the cards (the call / WhatsApp buttons). Staff only, like
      // every contact detail; a pre-061 database without `phone` just loses the buttons.
      supabase
        .from('athletes')
        .select('id, avatar_url, phone')
        .in('id', ids)
        .then((res) => listOf<{ id: string; avatar_url: string | null; phone: string | null }>('contact', res)),
      loadMonitoring(supabase, caller, ids, today, { listOf, lost }),
      readAway(supabase, ids),
      missedP,
    ]);
    if (current.athletes.some((a) => a.notRead)) lost('thisWeek', new PlanNotRead());
    const back = new Map((awayRows ?? []).flatMap((a) => {
      const day = backOn(settled(a, today));
      return day ? [[a.id, day] as [string, string]] : [];
    }));
    // Who is out, or has a break ahead. The caller coaches each of these or runs the academy, so they may know what kind.
    const away = await awayById(supabase, awayRows ?? [], today, caller.athleteId, () => true);
    const contact = new Map(people.map((p) => [p.id, p]));

    const board = buildCoachBoard({
      today,
      reports: [current.athletes, ...(previous ? [previous.athletes] : []), ...(upcoming ? [upcoming.athletes] : [])],
      feedback,
      back,
      ...(monitoring ? { monitoring } : {}),
      noData: await noDataP,
      ...((await withoutPlanP) ? { withoutPlan: true } : {}),
      ...(missed === undefined ? {} : { missed: missed?.counts ?? new Map<string, number>() }),
    });
    const trainees = board.trainees.map((t) => ({
      ...t,
      avatarUrl: contact.get(t.athleteId)?.avatar_url ?? null,
      phone: contact.get(t.athleteId)?.phone ?? null,
      ...away.get(t.athleteId),
    }));
    return NextResponse.json({ today, trainees, events: board.events,
      ...(board.runsWithoutPlan ? { runsWithoutPlan: board.runsWithoutPlan } : {}),
      ...(missed ? { missedStreak: { threshold: missed.threshold, people: missed.people, noData: missed.noData } } : {}),
      ...(awayRows ? {} : { availabilityUnread: true }), ...(missing.length ? { missing } : {}) });
  } catch (error) {
    console.error('coach-today error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load the board' }, { status: 500 });
  }
}

/**
 * Flag academy_monitoring_v1 (on by default, resolved for the caller; off = null, no new reasons): the window's
 * self-reports and pain reports, for the `rpeHigh` and `newPain` reasons (lib/academy/monitoring.ts).
 * Only for the trainees inside the caller's pain scope (staffMaySeePain), which for academy
 * trainees is the same coach / manager line `visibleTraineeIds` already drew. Read-only: no
 * seen_at / read_at stamps, like the feedback above. A failed read costs the reasons, not the board, and is named ('effort', 'pain').
 */
async function loadMonitoring(
  supabase: ReturnType<typeof createServerClient>,
  caller: Parameters<typeof monitoredTrainees>[1],
  ids: string[],
  today: string,
  { listOf, lost }: { listOf: <T>(part: CoachTodayPart, res: { data: unknown; error: unknown }) => T[]; lost: (part: CoachTodayPart, err: unknown) => void },
): Promise<{ reports: Array<TraineeReportRow & { athlete_id: string }>; painReports: Array<PainReportRow & { athlete_id: string }> } | null> {
  try {
    if (!(await isFeatureEnabled('academy_monitoring_v1', caller.athleteId))) return null;
    const scoped = await monitoredTrainees(supabase, caller, ids);
    if (!scoped.length) return { reports: [], painReports: [] };
    const since = addDaysToDateStr(today, -7);
    const [reports, painReports] = await Promise.all([
      supabase
        .from('academy_trainee_reports')
        .select('athlete_id, workout_date, rpe, pain, pain_area, pain_level')
        .in('athlete_id', scoped)
        .gte('workout_date', since)
        .then((res) => listOf<TraineeReportRow & { athlete_id: string }>('effort', res)),
      supabase
        .from('pain_reports')
        .select('id, athlete_id, created_at, area, side, severity, effect, status, seen_at')
        .in('athlete_id', scoped)
        .eq('status', 'open')
        .gte('created_at', `${since}T00:00:00Z`)
        .then((res) => listOf<PainReportRow & { athlete_id: string }>('pain', res)),
    ]);
    return { reports, painReports };
  } catch (err) {
    lost('effort', err);
    lost('pain', err);
    return null;
  }
}
