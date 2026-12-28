import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hasRole } from '@/lib/auth/roles';
import { israelNow, israelToday } from '@/lib/utils';
import { isCalendarDate } from '@/lib/calendar-date';
import { addDays } from '@/lib/week-story/model';
import { lastClosedWindow } from '@/lib/week-story/summary';
import { loadWeekSummary } from '@/lib/week-story/server';
import { loadWeekCompare } from '@/lib/week-story/compare-server';
import { buildWeekCard } from '@/lib/week-story/ios-card';
import { weekChoiceOf } from '@/lib/week-choice';
import { errorBody, internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const PRIVATE = { 'Cache-Control': 'private, no-store' };

/**
 * GET /api/week-story/card[?weekStart=YYYY-MM-DD (a Monday)&week=plan&athleteId=]  → { card } | { card: null }
 *
 * The one read behind the iOS weekly-summary card (task 222): km, runs, vs plan, best of the week,
 * the group comparison and the 4-week trend, for one ACTIVITY week (Monday–Sunday). Built only from
 * the weekly summary (loadWeekSummary) and the comparison (loadWeekCompare), so it can't disagree
 * with either. Default week = the last closed activity week, at any hour (the card is the app's,
 * not the Sunday-evening window's). `card: null` = no qualifying run that week, or not a club
 * member. Self only; staff may read anyone's. Contract: docs/contracts/week-card.md.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const q = new URL(request.url).searchParams;
  // `week=plan`: a Sunday–Saturday week, so `weekStart` must then be a Sunday (400 otherwise).
  const choice = weekChoiceOf(request);
  const staff = caller.isStaff || caller.isSuperUser || hasRole(caller, 'admin');
  const athleteId = (staff && q.get('athleteId')) || caller.athleteId;
  if (!athleteId) return NextResponse.json({ card: null, ...choice.echo }, { headers: PRIVATE });

  const raw = q.get('weekStart');
  let weekStart: string;
  if (raw) {
    if (!isCalendarDate(raw) || new Date(`${raw}T12:00:00Z`).getUTCDay() !== choice.startDay) {
      return NextResponse.json(errorBody(400, choice.plan ? 'weekStart must be a Sunday (YYYY-MM-DD) with week=plan' : 'weekStart must be a Monday (YYYY-MM-DD)'), { status: 400, headers: PRIVATE });
    }
    weekStart = raw;
  } else {
    weekStart = lastClosedWindow(israelToday(), israelNow().hour, choice.startDay).weekStart;
  }
  if (weekStart > israelToday()) return NextResponse.json(errorBody(400, 'future week'), { status: 400, headers: PRIVATE });

  try {
    const db = createServerClient();
    const window = { weekStart, weekEnd: addDays(weekStart, 6) };
    const [summary, compare] = await Promise.all([
      loadWeekSummary(db, athleteId, window),
      // The comparison is an extra: if it fails the card still ships, without group/trend.
      loadWeekCompare(db, athleteId, weekStart).catch((err) => {
        console.error('week card: compare failed:', errorCode(err));
        return null;
      }),
    ]);
    if (!summary) return NextResponse.json({ card: null, ...choice.echo }, { headers: PRIVATE });
    return NextResponse.json({ card: buildWeekCard(summary, compare), ...choice.echo }, { headers: PRIVATE });
  } catch (err) {
    console.error('GET /api/week-story/card failed:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500, headers: PRIVATE });
  }
}
