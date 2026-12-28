import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { errorBody, internalErrorBody } from '@/lib/api-error';
import { isCalendarDate } from '@/lib/calendar-date';
import { israelToday } from '@/lib/utils';
import { FEATURE_KEY, UNSUPPORTED_FIELDS, WEEK_RANGES, windowContaining, windowFrom, type WeekRange } from '@/lib/week-summary/model';
import { loadMeSummary, readClubDefault, readMe, readMine, settingsView } from '@/lib/week-summary/server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** Sleep and resting HR are health data: never cached anywhere but nowhere else either. */
const PRIVATE = { 'Cache-Control': 'private, no-store' };

/**
 * GET /api/week-summary[?range=sunSat|monSun&weekStart=YYYY-MM-DD]  (T94b, native_week_summary)
 *
 * The CALLER's own weekly summary — runs, km, run time, run calories (Garmin), sleep hours and
 * resting HR — for one week of the given range. SELF ONLY: there is no athleteId parameter and
 * staff get their own week like anyone else. `range` defaults to the caller's effective setting,
 * `weekStart` to the week containing today (Israel); a weekStart off the range's first weekday is 400.
 *
 * 200 → { summary: MeWeekSummary | null, window, me: { name, group }, settings: { effective, mine, club, customised }, unsupported }
 *   summary null = no run that week. A null number = no data → the client hides the row.
 *   In "view as" the sleep and resting HR fields are null, as in a week with no such data: the client hides the rows.
 * 404 when the flag is off for the caller.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  if (!caller.athleteId) return NextResponse.json(errorBody(403, 'no athlete', 'forbidden'), { status: 403, headers: PRIVATE });
  const db = createServerClient();
  if (!(await isFeatureEnabled(FEATURE_KEY, caller.athleteId, db))) {
    return NextResponse.json(errorBody(404, 'not enabled', 'not_found'), { status: 404, headers: PRIVATE });
  }
  const q = new URL(request.url).searchParams;
  const rangeRaw = q.get('range');
  if (rangeRaw && !(WEEK_RANGES as readonly string[]).includes(rangeRaw)) {
    return NextResponse.json(errorBody(400, 'range must be sunSat|monSun'), { status: 400, headers: PRIVATE });
  }
  const startRaw = q.get('weekStart');
  if (startRaw && !isCalendarDate(startRaw)) {
    return NextResponse.json(errorBody(400, 'weekStart must be YYYY-MM-DD'), { status: 400, headers: PRIVATE });
  }
  try {
    const [club, mine] = await Promise.all([readClubDefault(db), readMine(db, caller.athleteId)]);
    const settings = settingsView(club, mine);
    const range = (rangeRaw as WeekRange | null) ?? settings.effective.range;
    const w = startRaw ? windowFrom(range, startRaw) : windowContaining(range, israelToday());
    if (!w) return NextResponse.json(errorBody(400, 'weekStart is not the first day of that range'), { status: 400, headers: PRIVATE });
    const [own, me] = await Promise.all([loadMeSummary(db, caller.athleteId, w), readMe(db, caller.athleteId)]);
    // "View as": the caller's id is the viewed person's, and their sleep and resting HR are for nobody but them.
    const summary = own && caller.viewingAsBy
      ? { ...own, sleepHours: null, sleepMinutes: null, sleepNights: null, restingHr: null, lastWeek: { ...own.lastWeek, restingHr: null } }
      : own;
    return NextResponse.json({ summary, window: w, me, settings, unsupported: UNSUPPORTED_FIELDS }, { headers: PRIVATE });
  } catch (err) {
    console.error('[week-summary] read failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to read the week'), { status: 500, headers: PRIVATE });
  }
}
