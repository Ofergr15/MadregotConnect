import { NextResponse } from 'next/server';
import { requireAcademyManager } from '@/lib/academy/pairing-server';
import { computeAcademyWeekAdherence } from '@/lib/academy/report';
import { loadAcademySettings } from '@/lib/academy/settings-server';
import { previewRecipients, previewWeekStart, reportRows, reportSkip } from '@/lib/academy/report-preview';
import { academyWeeklyReportEmail } from '@/lib/email';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/report-preview?weekStart=YYYY-MM-DD — the academy weekly report as the cron would
 * build it, for academy staff (task 306). DRY RUN: it builds the mail and never sends it (no
 * sendEmail import here; academyReportPreview.test.ts pins that). Same rows, same skip rule, same
 * builder as api/cron/academy-report, so what the page shows is what the coach would get.
 */
export async function GET(request: Request) {
  try {
    const { denied } = await requireAcademyManager(request);
    if (denied) return denied;
    const { searchParams } = new URL(request.url);
    const weekStart = previewWeekStart(searchParams.get('weekStart'));
    const [settings, report] = await Promise.all([
      loadAcademySettings(),
      computeAcademyWeekAdherence({ weekStart, runFigures: true }),
    ]);
    const rows = reportRows(report);
    const skip = reportSkip(rows);
    const mail = skip ? null : academyWeeklyReportEmail({ weekStart: report.weekStart, weekEnd: report.weekEnd, rows });
    return NextResponse.json({
      dryRun: true,
      weekStart: report.weekStart,
      weekEnd: report.weekEnd,
      reportDay: settings.report.day,
      recipients: previewRecipients(settings.report.recipients),
      athletes: rows.length,
      wouldSend: !!mail,
      reason: skip,
      subject: mail?.subject ?? null,
      html: mail?.html ?? null,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err: unknown) {
    console.error('GET /api/academy/report-preview error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
