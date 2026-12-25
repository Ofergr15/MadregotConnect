import { NextResponse } from 'next/server';
import { reportRouteError } from '@/lib/sentry/report-route-error';
import { unstable_cache } from 'next/cache';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { computeRoster } from '@/lib/coach/roster-server';
import { daysAgo, painAnswerEyes, ROSTER_PAIN_DAYS } from '@/lib/feedback/pain-answer-readers';
import { rosterFor } from '@/lib/feedback/pain-view';
import { internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/coach/roster?week=<plan Sunday>
//
// One call for the coach's סקירה and רצים: per runner the Sunday plan strip,
// targets, Monday-week km, the attention flags (lib/coach/attention.ts) and the
// club totals. Staff-only (requireStaff, from the verified session). The payload
// is computed for the whole club and cached for two minutes per week, like
// /api/coach/pulse; each caller's copy then loses the pain of the runners they may not
// see it for (staffMaySeePain), after the cache.
const cached = unstable_cache(
  (week: string) => computeRoster(createServerClient(), { week: week || null }),
  ['coach-roster-v1'],
  { revalidate: 120 },
);

async function roster(week: string) {
  try {
    return await cached(week);
  } catch (err) {
    if (err instanceof Error && /incrementalCache missing/.test(err.message)) {
      return computeRoster(createServerClient(), { week: week || null });
    }
    throw err;
  }
}

export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  try {
    const week = new URL(request.url).searchParams.get('week') || '';
    if (week && !isCalendarDate(week)) {
      return NextResponse.json({ error: 'week must be YYYY-MM-DD' }, { status: 400 });
    }
    const full = await roster(week);
    const sees = await painAnswerEyes(createServerClient(), caller, full.runners.map((r) => r.id));
    return NextResponse.json(rosterFor(full, (id) => sees(id, daysAgo(ROSTER_PAIN_DAYS))));
  } catch (error: any) {
    console.error('[coach/roster] failed:', error);
    reportRouteError('coach/roster', error);
    return NextResponse.json(internalErrorBody('Failed to load roster'), { status: 500 });
  }
}
