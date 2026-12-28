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
import { DEFAULT_WEEK, PLAN_WEEK, weekKindOf, type WeekChoice } from '@/lib/week-choice';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/coach/roster?week=<plan Sunday>
// GET /api/coach/roster?weekKind=plan[&week=<plan Sunday>]
//
// `week` is a date here, so the Sunday to Saturday choice (lib/week-choice.ts) has its own name,
// `weekKind=plan`; `week=plan` stays a 400. With it each runner also has `kmWeekPlan` (Sunday to
// Saturday, runs only; `planKm` counts rides too) each strip day `runKm` (`km` without
// the rides) and `lastRunDay` (`lastRun` without them), and `kmWeek`, `club.km` and `club.kmPrevSamePoint`
// (last week up to the same day) all count from Sunday.
//
// One call for the coach's סקירה and רצים: per runner the Sunday plan strip,
// targets, Monday-week km, the attention flags (lib/coach/attention.ts) and the
// club totals. Staff-only (requireStaff, from the verified session). The payload
// is computed for the whole club and cached for two minutes per week, like
// /api/coach/pulse; each caller's copy then loses the pain of the runners they may not
// see it for (staffMaySeePain), after the cache.
const compute = (week: string, choice: WeekChoice) => computeRoster(createServerClient(), { week: week || null, startDay: choice.startDay });
// One key per week choice: every coach shares these, and a Monday copy must never answer `weekKind=plan`.
const cachedMonday = unstable_cache((week: string) => compute(week, DEFAULT_WEEK), ['coach-roster-v1'], { revalidate: 120 });
const cachedSunday = unstable_cache((week: string) => compute(week, PLAN_WEEK), ['coach-roster-v1', 'week-plan'], { revalidate: 120 });

async function roster(week: string, choice: WeekChoice) {
  try {
    return await (choice.plan ? cachedSunday(week) : cachedMonday(week));
  } catch (err) {
    if (err instanceof Error && /incrementalCache missing/.test(err.message)) {
      return compute(week, choice);
    }
    throw err;
  }
}

export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  try {
    const choice = weekKindOf(request);
    const week = new URL(request.url).searchParams.get('week') || '';
    if (week && !isCalendarDate(week)) {
      return NextResponse.json({ error: 'week must be YYYY-MM-DD' }, { status: 400 });
    }
    const full = await roster(week, choice);
    const sees = await painAnswerEyes(createServerClient(), caller, full.runners.map((r) => r.id));
    return NextResponse.json({ ...rosterFor(full, (id) => sees(id, daysAgo(ROSTER_PAIN_DAYS))), ...choice.echo });
  } catch (error: any) {
    console.error('[coach/roster] failed:', errorCode(error));
    reportRouteError('coach/roster', error);
    return NextResponse.json(internalErrorBody('Failed to load roster'), { status: 500 });
  }
}
