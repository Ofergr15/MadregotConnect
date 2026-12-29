import type { createServerClient } from '@/lib/supabase/server';
import { academyReportSubject } from '@/lib/email';
import { readTickLedger } from '@/lib/cron/tick-ledger';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { addDaysToDateStr } from '@/lib/utils';

/**
 * Which weeks the academy's weekly mail already told about, and by which week of km (`academy_report_sunday_week`).
 * A mail that counted Sunday to Saturday leaves its week in the tick's ledger (`reportWeekTag`); one from before is
 * known only by its row in `email_log`. Everything here only reads.
 */
type Db = ReturnType<typeof createServerClient>;

/** Answers after which the mail may still have gone out (lib/email/transport.ts, send.ts). */
export const UNCLEAR: ReadonlySet<string> = new Set(['application_error', 'internal_server_error', 'resend_error', 'exception', 'outbound_timeout']);

/** The mail counts km Sunday to Saturday. Club scope: only the club row counts. */
export const reportFromSunday = (db: Db): Promise<boolean> => clubSwitchOn('academy_report_sunday_week', db);

export const reportWeekTag = (weekStart: string): string => `academyReportWeek:${weekStart}`;

const NOT_SENT = ['skipped', 'refused', 'failed'];

/** Did a mail about this plan week go out, or may it have? By its subject, which names the week. Throws when not read. */
export async function reportMailed(db: Db, weekStart: string): Promise<boolean> {
  const weekEnd = addDaysToDateStr(weekStart, 6);
  const { data, error } = await db.from('email_log').select('status, error_code')
    .eq('template', 'academy_weekly_report').eq('subject', academyReportSubject(weekStart, weekEnd))
    // The subject has no year.
    .gte('created_at', `${weekEnd}T00:00:00Z`).limit(200);
  if (error) throw error;
  return ((data || []) as Array<{ status: string | null; error_code: string | null }>)
    .some((r) => !NOT_SENT.includes(r.status ?? '') || UNCLEAR.has(r.error_code ?? ''));
}

/**
 * The first mail from Sunday follows one that counted Monday to Sunday, so this week's Sunday is in both: that day, for the
 * mail to say so. null = it is only here. Throws when not read.
 */
export async function sundayInBothMails(db: Db, weekStart: string): Promise<string | null> {
  const before = addDaysToDateStr(weekStart, -7);
  if (!(await reportMailed(db, before))) return null;
  const fromSunday = await readTickLedger(db, reportWeekTag(before));
  if (fromSunday === null) throw new Error('the row of the week before was not read');
  return fromSunday ? null : weekStart;
}
