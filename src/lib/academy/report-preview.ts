// The academy weekly report, decided without sending (task 306). The cron (api/cron/academy-report)
// and the staff preview (api/academy/report-preview) both read these, so the preview says exactly
// what the cron would do with the same week. Pure; pinned by academyReportPreview.test.ts.

import type { AcademyReportRow } from '@/lib/email';
import type { AcademyWeekReport } from './report';
// lib/utils, not ./report: the preview PAGE imports this file, and ./report pulls server-only code.
import { addDaysToDateStr as addDaysStr, planWeekStartOf as sundayOf } from '@/lib/utils';

/** The email's rows, one per trainee: every workout counted, as weekly-report.ts `mailParams` counts them. */
export function reportRows(report: Pick<AcademyWeekReport, 'athletes'>): AcademyReportRow[] {
  return report.athletes.map((a) => {
    const { completedCount, plannedCount, completionRate, avgScore } = a.week.all ?? a.week;
    return { name: a.name, completedCount, plannedCount, completionRate, avgScore, ...(a.noPlan ? { noPlan: true as const } : {}) };
  });
}

/** Why a week's report would not go out. The strings are the cron's JSON `reason`, unchanged. */
export type ReportSkip = 'no academy athletes' | 'no planned workouts';

export function reportSkip(rows: readonly AcademyReportRow[]): ReportSkip | null {
  if (!rows.length) return 'no academy athletes';
  // Nothing planned for anyone → no email (avoids empty digests in off-weeks).
  if (!rows.some((r) => r.plannedCount > 0)) return 'no planned workouts';
  return null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The week the preview shows: `?weekStart=` snapped to its Sunday, else the week the next send
 * reports on (the last completed Sun–Sat). A malformed value is ignored, never thrown.
 */
export function previewWeekStart(param: string | null | undefined, today: string | null = null): string {
  if (param && DATE.test(param) && !Number.isNaN(Date.parse(param))) return sundayOf(param);
  return addDaysStr(sundayOf(today), -7);
}

/** Who it would go to: the academy settings' list, or the club's default inbox (not named here). */
export function previewRecipients(recipients: readonly string[]): { list: string[]; fallback: boolean } {
  const list = recipients.map((r) => r.trim()).filter(Boolean);
  return { list, fallback: list.length === 0 };
}
