import { NextResponse } from 'next/server';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { countWaiting } from '@/lib/admin/waiting-requests';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/needs-you — the counts behind "מה חדש?"'s "דורש אותך" (2026-10-20):
 * join requests waiting for a decision (and how long the oldest has waited) and new
 * bug reports. The feedback count comes from /api/staff/attention, which already owns
 * that rule. Who counts as waiting is lib/admin/waiting-requests, the same rule the list
 * (GET /api/admin/registrations) uses. Only things that wait for an action; the screen hides a zero.
 */
export async function GET(request: Request) {
  try {
    return await needsYou(request);
  } catch (err) {
    console.error('[admin/needs-you] failed:', err);
    reportRouteError('admin/needs-you', err);
    return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  }
}

async function needsYou(request: Request) {
  const { denied } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  // null = that read failed: "not known", never "nobody is waiting".
  const [waiting, reports] = await Promise.all([
    countWaiting(db).catch((err: unknown) => {
      console.error('[admin/needs-you] join requests read failed:', err);
      return null;
    }),
    db.from('feedback').select('id', { count: 'exact', head: true }).eq('status', 'new'),
  ]);
  if (reports.error) console.error('[admin/needs-you] reports read failed:', reports.error.message);
  return NextResponse.json({
    join: waiting ? waiting.join : null,
    joinOldestDays: waiting ? waiting.oldestDays : null,
    reports: reports.error ? null : reports.count ?? 0,
  });
}
