import { NextResponse } from 'next/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isAcademyManager, visibleTraineeIds } from '@/lib/academy/pairing-server';
import { loadAcademySettings } from '@/lib/academy/settings-server';
import { buildWeeklyReport, kmWindowOf, mailParams, reportPlanWeek, skipReason, type WeeklyReportData } from '@/lib/academy/weekly-report';
import { addDaysToDateStr } from '@/lib/utils';
import { PLAN_WEEK, weekChoiceOf, type WeekChoice } from '@/lib/week-choice';
import { academyWeeklyReportEmail } from '@/lib/email';
import { internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { errorCode } from '@/lib/errors/swallowed';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { reportFromSunday, sundayInBothMails } from '@/lib/academy/report-sent';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/academy/weekly-report/preview[?weekStart=YYYY-MM-DD][&scope=coach]
 *
 * DRY RUN of the Monday academy report: the same data and the same subject + HTML
 * the cron (/api/cron/academy-report) would mail for that week — and nothing is
 * sent, logged as sent, or written. Default week = the last completed plan week,
 * exactly as the cron picks it.
 *
 * `week=plan` counts the km Sunday to Saturday, in the rows and in the HTML. While `academy_report_sunday_week`
 * is off the mail goes out with the Monday week, so with it the preview can differ from the mail. On: always as the mail.
 *
 * Scope (#204): the manager previews the whole academy, as the mail goes; an
 * academy coach previews only their OWN trainees' rows (`visibleTraineeIds`), and
 * the recipient list (email addresses) is shown to the manager only.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required', code: 'staff_required' }, { status: 403 });
    }
    const override = new URL(request.url).searchParams.get('weekStart');
    if (override && !isCalendarDate(override)) {
      return NextResponse.json({ error: 'weekStart must be YYYY-MM-DD', code: 'bad_request' }, { status: 400 });
    }

    const visible = await visibleTraineeIds(caller, request, { orThrow: true });
    const db = createServerClient();
    const fromSunday = await reportFromSunday(db);
    const choice = fromSunday ? PLAN_WEEK : weekChoiceOf(request);
    const { startDay } = choice;
    const weekStart = reportPlanWeek(override);
    const data = visible === null
      ? await buildWeeklyReport(weekStart, { startDay })
      : visible.size
        ? await buildWeeklyReport(weekStart, { onlyAthleteIds: [...visible], startDay })
        : emptyWeek(weekStart, choice);
    const why = skipReason(data);
    // As the cron does it. Only the whole academy's: the mail's line speaks of all of it.
    const skip = why === 'no planned workouts' && visible === null && await clubSwitchOn('academy_report_no_plan', db) ? null : why;
    const kmDayInBoth = fromSunday && !skip ? await sundayInBothMails(db, data.weekStart) : null;
    const email = skip ? null : academyWeeklyReportEmail({ ...mailParams(data), ...(kmDayInBoth ? { kmDayInBoth } : {}) });
    const manager = isAcademyManager(caller);
    const { recipients, day } = (await loadAcademySettings()).report;

    return NextResponse.json(
      {
        dryRun: true,
        scope: visible === null ? 'academy' : 'own',
        wouldSend: !skip,
        reason: skip,
        reportDay: day,
        ...(manager ? { recipients: recipients.length ? recipients : 'default' } : {}),
        weekStart: data.weekStart,
        weekEnd: data.weekEnd,
        kmWeekStart: data.kmWeekStart,
        kmWeekEnd: data.kmWeekEnd,
        rows: data.rows,
        subject: email?.subject ?? null,
        html: email?.html ?? null,
        ...choice.echo,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (err: unknown) {
    console.error('GET /api/academy/weekly-report/preview error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/** A coach with no trainees: the week's frame and no rows, without a report query. */
function emptyWeek(weekStart: string, choice: WeekChoice): WeeklyReportData {
  return { weekStart, weekEnd: addDaysToDateStr(weekStart, 6), ...kmWindowOf(weekStart, choice.startDay), rows: [] };
}
