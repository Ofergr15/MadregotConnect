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
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { visibleTraineeIds } from '@/lib/academy/pairing-server';
import { allAcademyTraineeIds } from '@/lib/academy/book-server';
import { computeAcademyWeekAdherence } from '@/lib/academy/report';
import { buildCoachBoard, type FeedbackRow } from '@/lib/academy/coach-today';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { isFeatureEnabled } from '@/lib/features/server';
import { runnersCallerSeesAsStaff } from '@/lib/feedback/pain-server';
import type { PainReportRow, TraineeReportRow } from '@/lib/academy/monitoring';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const FEEDBACK_COLS = 'athlete_id, created_at, feel, difficulty, pain, pain_detail, wants_feedback, comment, coach_reply';

export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }
    const supabase = createServerClient();
    const visible = await visibleTraineeIds(caller, request);
    const ids = visible === null ? await allAcademyTraineeIds(supabase) : [...visible];
    if (!ids.length) return NextResponse.json({ today: israelToday(), trainees: [], events: [] });

    const today = israelToday();
    const thisWeek = planWeekStartOf(today);
    const lastWeek = addDaysToDateStr(thisWeek, -7);
    // On the week's last day "tomorrow" is the next plan week.
    const nextWeek = addDaysToDateStr(today, 1) > addDaysToDateStr(thisWeek, 6) ? addDaysToDateStr(thisWeek, 7) : null;

    const [current, previous, upcoming, feedback, people, monitoring] = await Promise.all([
      // Execution only where the board prints a score: this week (today's ring).
      computeAcademyWeekAdherence({ weekStart: thisWeek, onlyAthleteIds: ids, withExecution: true }),
      computeAcademyWeekAdherence({ weekStart: lastWeek, onlyAthleteIds: ids }),
      nextWeek ? computeAcademyWeekAdherence({ weekStart: nextWeek, onlyAthleteIds: ids }) : Promise.resolve(null),
      supabase
        .from('workout_feedback')
        .select(FEEDBACK_COLS)
        .in('athlete_id', ids)
        .gte('created_at', `${addDaysToDateStr(today, -7)}T00:00:00Z`)
        .then(({ data, error }) => (error ? [] : (data as FeedbackRow[]))),
      // Photo and phone for the cards (the call / WhatsApp buttons). Staff only, like
      // every contact detail; a pre-061 database without `phone` just loses the buttons.
      supabase
        .from('athletes')
        .select('id, avatar_url, phone')
        .in('id', ids)
        .then(({ data, error }) => (error ? [] : (data as Array<{ id: string; avatar_url: string | null; phone: string | null }>))),
      loadMonitoring(supabase, caller, ids, today),
    ]);
    const contact = new Map(people.map((p) => [p.id, p]));

    const board = buildCoachBoard({
      today,
      reports: [current.athletes, previous.athletes, ...(upcoming ? [upcoming.athletes] : [])],
      feedback,
      ...(monitoring ? { monitoring } : {}),
    });
    const trainees = board.trainees.map((t) => ({
      ...t,
      avatarUrl: contact.get(t.athleteId)?.avatar_url ?? null,
      phone: contact.get(t.athleteId)?.phone ?? null,
    }));
    return NextResponse.json({ today, trainees, events: board.events });
  } catch (error) {
    console.error('coach-today error:', error);
    return NextResponse.json({ error: 'Failed to load the board' }, { status: 500 });
  }
}

/**
 * Flag academy_monitoring_v1 (resolved for the caller; off = null, no new reasons): the window's
 * self-reports and pain reports, for the `rpeHigh` and `newPain` reasons (lib/academy/monitoring.ts).
 * Only for the trainees inside the caller's pain scope (staffMaySeePain), which for academy
 * trainees is the same coach / manager line `visibleTraineeIds` already drew. Read-only: no
 * seen_at / read_at stamps, like the feedback above. A failed read costs the reasons, not the board.
 */
async function loadMonitoring(
  supabase: ReturnType<typeof createServerClient>,
  caller: Parameters<typeof runnersCallerSeesAsStaff>[1],
  ids: string[],
  today: string,
): Promise<{ reports: Array<TraineeReportRow & { athlete_id: string }>; painReports: Array<PainReportRow & { athlete_id: string }> } | null> {
  try {
    if (!(await isFeatureEnabled('academy_monitoring_v1', caller.athleteId))) return null;
    const scoped = [...(await runnersCallerSeesAsStaff(supabase, caller, ids))];
    if (!scoped.length) return { reports: [], painReports: [] };
    const since = addDaysToDateStr(today, -7);
    const [reports, painReports] = await Promise.all([
      supabase
        .from('academy_trainee_reports')
        .select('athlete_id, workout_date, rpe, pain, pain_area, pain_level')
        .in('athlete_id', scoped)
        .gte('workout_date', since)
        .then(({ data, error }) => (error ? [] : (data as Array<TraineeReportRow & { athlete_id: string }>))),
      supabase
        .from('pain_reports')
        .select('id, athlete_id, created_at, area, side, severity, effect, status, seen_at')
        .in('athlete_id', scoped)
        .eq('status', 'open')
        .gte('created_at', `${since}T00:00:00Z`)
        .then(({ data, error }) => (error ? [] : (data as Array<PainReportRow & { athlete_id: string }>))),
    ]);
    return { reports, painReports };
  } catch (err) {
    console.error('coach-today monitoring failed (no rpeHigh/newPain):', err);
    return null;
  }
}
