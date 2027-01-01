import { monitorCron } from '@/lib/sentry/cron';
import { NextResponse } from 'next/server';
import { buildWeeklyReport, mailParams, reportPlanWeek, skipReason, type WeeklyReportData } from '@/lib/academy/weekly-report';
import { sendAcademyWeeklyReport } from '@/lib/email';
import { loadAcademySettings } from '@/lib/academy/settings-server';
import { israelNow, SUNDAY_WEEK } from '@/lib/utils';
import { cronPaused } from '@/lib/cron-pause';
import { cronAuthDenied } from '@/lib/cron/auth';
import { createServerClient } from '@/lib/supabase/server';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { tickLedger } from '@/lib/cron/tick-ledger';
import { allAcademyTraineeIds } from '@/lib/academy/book-server';
import { sweepActivityLoads, type SweepResult } from '@/lib/academy/load-server';
import { reportFromSunday, reportMailed, reportWeekTag, sundayInBothMails, UNCLEAR } from '@/lib/academy/report-sent';
import { errorCode, describeSwallowed, noteSwallowed } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Weekly academy compliance report to the coach.
 *
 * Scheduled via Vercel Cron (see vercel.json). Reports on the PREVIOUS completed
 * week (the Sunday before this week's Sunday), so it captures a full Sun–Sat.
 *
 * Auth: Vercel attaches `Authorization: Bearer <CRON_SECRET>` to cron calls when
 * CRON_SECRET is set; reject anything else so the public can't trigger emails.
 * Also runnable manually with the same header for testing.
 *
 * Every day, report day or not, it then prices the trainees' missing activity loads
 * (migration 142, lib/academy/load-server.ts) within a 25 s budget, so the coach's
 * readiness board is complete for trainees who never open the app. That step never
 * fails the cron: its errors are logged and its result rides in the JSON as `loads`.
 */
async function run(request: Request) {
  if (await cronPaused()) return NextResponse.json({ paused: true });
  const denied = cronAuthDenied(request);
  if (denied) return denied;

  // A failed report must not cost the trainees their nightly loads, nor the reverse.
  let failure: unknown;
  const attempt = async (work: () => Promise<Record<string, unknown>>) => {
    try {
      return await work();
    } catch (err) {
      console.error('academy-report: weekly report failed:', errorCode(err));
      failure = err;
      return null;
    }
  };
  let report = await attempt(() => weeklyReport(request));
  const loads = await sweepLoads();
  // The next day this runs is not the report day, so a rate limit gets one more try after the loads.
  const again = !report && failure instanceof MailNotTaken ? failure.again : undefined;
  if (again) report = await attempt(again);
  if (report) return NextResponse.json({ ...report, loads });

  // The last error logged before a 500 is the one that reaches Sentry (lib/sentry/capture-5xx.ts).
  const lost = new Error(failure instanceof MailNotTaken ? failure.message : `not sent: ${describeSwallowed(failure)}`);
  lost.name = 'AcademyWeeklyMailNotSent';
  console.error('academy-report:', lost);
  // A database error is a plain object: its code and message, not "[object Object]".
  return NextResponse.json({ sent: false, error: describeSwallowed(failure), loads }, { status: 500 });
}

/**
 * The mail service did not take the mail: a failed run, or its only trace is a 200 nobody reads. `again` sends the very
 * same mail, and is there only for a rate limit: it surely was not taken and may be later. When nobody knows whether it
 * went out, it is not sent a second time.
 */
class MailNotTaken extends Error {
  constructor(code: string, readonly again?: () => Promise<Record<string, unknown>>) {
    super(UNCLEAR.has(code) ? `no clear answer from the mail service, it may have gone out: ${code}` : `not sent, the mail service refused it: ${code}`);
    this.name = 'MailNotTaken';
  }
}

/** The report is built once a week, so a read that failed gets one more try. Nothing is sent before it is built. */
const REPORT_RETRY_MS = 5_000;

async function twice<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    noteSwallowed('academy-report: a read failed, trying once more', err);
    await new Promise((r) => setTimeout(r, REPORT_RETRY_MS));
    return read();
  }
}

const buildReport = (week: string, fromSunday: boolean): Promise<WeeklyReportData> =>
  twice(() => (fromSunday ? buildWeeklyReport(week, { startDay: SUNDAY_WEEK }) : buildWeeklyReport(week)));

/** The nightly activity-load step. */
const LOAD_SWEEP_BUDGET_MS = 25_000;

async function sweepLoads(): Promise<SweepResult | { error: string }> {
  try {
    const supabase = createServerClient();
    const athletes = await allAcademyTraineeIds(supabase);
    return await sweepActivityLoads(supabase, { athletes, budgetMs: LOAD_SWEEP_BUDGET_MS });
  } catch (err) {
    console.error('academy-report: activity load sweep failed:', errorCode(err));
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** The weekly email, as the JSON body the cron answers with. */
async function weeklyReport(request: Request): Promise<Record<string, unknown>> {
  // Coach-configured delivery: which weekday to send + who receives it.
  const settings = await loadAcademySettings();
  const { recipients, day: reportDay } = settings.report;

  const { searchParams } = new URL(request.url);
  const override = searchParams.get('weekStart');
  const force = searchParams.get('force') === '1'; // testing: bypass the day gate

  // Turned off in the academy's settings (off until somebody turns it on): nobody gets it.
  if (!settings.report.on && !force) return { sent: false, reason: 'turned off in the academy settings' };

  // The Vercel cron pings this daily (see vercel.json); only actually send on the
  // coach's chosen weekday (Israel time). ?force=1 or ?weekStart= bypasses for tests.
  if (!override && !force && israelNow().weekday !== reportDay) {
    return { sent: false, reason: 'not the configured report day', today: israelNow().weekday, reportDay };
  }

  // The last completed PLAN week (Sun–Sat) for compliance, and the Monday ACTIVITY
  // week inside it for km — lib/academy/weekly-report.ts. ?weekStart= overrides.
  // `academy_report_sunday_week`: km count the plan week too. It is over on every report day.
  const fromSunday = await reportFromSunday(createServerClient());
  const data = await buildReport(reportPlanWeek(override), fromSunday);
  const weekStart = data.weekStart;
  // No athletes, or nothing planned for anyone → no mail (avoids empty digests in off-weeks).
  const skip = skipReason(data);
  const db = fromSunday || skip === 'no planned workouts' ? createServerClient() : null;
  if (skip && !(db && skip === 'no planned workouts' && await clubSwitchOn('academy_report_no_plan', db))) return { sent: false, reason: skip, weekStart };
  // From Sunday: a week that was mailed before the switch is not mailed again, and a day in both mails is said.
  let kmDayInBoth: string | null = null;
  if (db && fromSunday) {
    if (await twice(() => reportMailed(db, weekStart))) return { sent: false, reason: 'sent already', weekStart };
    kmDayInBoth = await twice(() => sundayInBothMails(db, weekStart));
  }
  // A week nobody had a plan for, and every week from Sunday, is mailed once: its row is written before the mail, and only one run can write it.
  const once = db && tickLedger(db, (step, err) => console.error(`academy-report: ${step}:`, errorCode(err)));
  const tag = fromSunday ? reportWeekTag(weekStart) : `academyReportNoPlan:${weekStart}`;
  if (once && !(await once.claimFired(tag))) {
    // Another run has the week, or the row was not written. The second is a failure: tried once more, and then said.
    if ((await once.already(tag)) === true) return { sent: false, reason: 'sent already', weekStart };
    await new Promise((r) => setTimeout(r, REPORT_RETRY_MS));
    if (!(await once.claimFired(tag))) {
      if ((await once.already(tag)) === true) return { sent: false, reason: 'sent already', weekStart };
      throw new Error('the row that keeps it to one mail was not written');
    }
  }

  // Send to the coach-configured recipients (comma-joined for nodemailer);
  // falls back to ADMIN_EMAIL inside the mailer when none are set.
  const to = recipients.length > 0 ? recipients.join(', ') : undefined;
  // One key for both tries: whoever got the first one doesn't get a second.
  const mail = { ...mailParams(data), ...(kmDayInBoth ? { kmDayInBoth } : {}), to, idempotencyKey: crypto.randomUUID() };
  let tries = 0;
  const send = async (): Promise<Record<string, unknown>> => {
    // Nothing throws when the mail service refuses: the answer says so.
    const result = await sendAcademyWeeklyReport(mail);
    tries += 1;
    if (once) {
      // Refused for sure: the week is free again. A rate limit keeps it for its second try; no clear answer keeps it for good.
      if (result.ok || UNCLEAR.has(result.code)) await once.markFired(tag, result.ok ? 1 : 0);
      else if (result.code !== 'rate_limit_exceeded' || tries > 1) await once.releaseFired(tag);
    }
    // The dev deployment writes to nobody on purpose.
    if (!result.ok && result.code === 'dev-surface-guard') return { sent: false, reason: result.reason, weekStart };
    if (!result.ok) throw new MailNotTaken(result.code, result.code === 'rate_limit_exceeded' ? send : undefined);
    return {
      sent: true,
      weekStart,
      kmWeekStart: data.kmWeekStart,
      athletes: data.rows.length,
      recipients: recipients.length || 'default',
    };
  };
  return send();
}

export const GET = monitorCron('/api/cron/academy-report', run);
export const POST = monitorCron('/api/cron/academy-report', run);
