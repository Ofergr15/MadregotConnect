import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { addDaysToDateStr } from '@/lib/utils';
import { copyClubWeek, countWorkouts, isClubWeek, isSunday } from '@/lib/coach/club-week-tools';
import { loadClubWeek } from '@/lib/coach/club-week-server';
import { internalErrorBody } from '@/lib/api-error';
import { reportRouteError } from '@/lib/sentry/report-route-error';

export const dynamic = 'force-dynamic';

// GET /api/coach/club-week/copy?toWeek=YYYY-MM-DD (a Sunday)&fromWeek=YYYY-MM-DD (default toWeek − 7)
//   → 200 { fromWeek, toWeek, parsed, workouts, sourceStatus, targetExists, targetPlanId }
//   → 409 { error: 'no-source-week' } when the source Sunday has no club week
//
// TP-VS-MADREGOT B3 (F-12, "TP #8"): copy last week's CLUB plan forward, for the web club
// builder (dashboard/plan/new, which saves to weekly_plans). PREVIEW ONLY — nothing is
// written: the builder loads the copy, the coach edits, and it is saved the way every week
// is (POST / PUT /api/plans, their gates and side effects). `targetExists` lets the builder
// warn before a save would replace a week that already has a club row.
//
// The copy is the same days and workouts with every week-only key dropped
// (lib/coach/club-week-tools.ts WEEK_ONLY_KEYS), so the save re-stamps the matcher keys.
// (The native plan builder has its own copy at POST /api/plan-builder/weeks/[week]/copy-last,
// on weekly_plan_versions; this does not touch that store.)
//
// Staff only (requireStaffCaller — the same set GET /api/plans shows a club week to with
// its drafts). Behind `club_plan_tools` (off by default): 404 while it is off.
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!(await isFeatureEnabled('club_plan_tools', caller.athleteId).catch(() => false))) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  try {
    const sp = new URL(request.url).searchParams;
    const toWeek = sp.get('toWeek') || '';
    if (!isSunday(toWeek)) return NextResponse.json({ error: 'toWeek must be a Sunday (YYYY-MM-DD)' }, { status: 400 });
    const fromWeek = sp.get('fromWeek') || addDaysToDateStr(toWeek, -7);
    if (!isSunday(fromWeek)) return NextResponse.json({ error: 'fromWeek must be a Sunday (YYYY-MM-DD)' }, { status: 400 });
    if (fromWeek === toWeek) return NextResponse.json({ error: 'fromWeek and toWeek are the same week' }, { status: 400 });

    const db = createServerClient();
    const [source, target] = await Promise.all([loadClubWeek(db, fromWeek), loadClubWeek(db, toWeek)]);
    if (!source || !isClubWeek(source.parsed_workouts)) {
      return NextResponse.json({ error: 'no-source-week', fromWeek }, { status: 409 });
    }
    const parsed = copyClubWeek(source.parsed_workouts);
    return NextResponse.json({
      fromWeek,
      toWeek,
      parsed,
      workouts: countWorkouts(parsed),
      sourceStatus: source.status,
      targetExists: !!target,
      targetPlanId: target?.id ?? null,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[coach/club-week/copy] failed:', error);
    reportRouteError('coach/club-week/copy', error);
    return NextResponse.json(internalErrorBody('Failed to copy the week'), { status: 500 });
  }
}
