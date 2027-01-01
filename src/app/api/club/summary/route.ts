import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { loadClubSummary } from '@/lib/club/summary';
import { painEyes } from '@/lib/feedback/pain-server';
import { weekChoiceOf } from '@/lib/week-choice';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/club/summary — Club v2 (Q-210), pack by pack.
 *
 * Member-gated: this is `requireMember` (any verified club member), resolved once
 * so the same session answers the staff question too — `isStaff || isSuperUser`
 * is exactly the `requireStaff` predicate. Pain-report reporter names (and the
 * attendance "missed" names) are only built for that staff caller; a runner gets
 * counts. Recorded exposure change, 2026-12-18. A staff caller is named only the reporters
 * whose pain they may see (staffMaySeePain); the counts stay the club's.
 * `counts=1` (2026-12-31) adds `historyAcademy` and `areasAllWeeks`: counts for that staff caller alone, for ניהול › פציעות in the app, and `adherence.parts` (2027-01-01): each pack's planned and done workouts by week, without the academy's members.
 * `week=plan`: the km weeks are Sunday to Saturday, like the plan weeks beside them.
 *
 * `mine` (2026-12-30): the VIEWER's own pack only: its km rank among the packs, whether they ran today, how many of that pack ran today.
 * Identity is the JWT (null in view-as / no athlete row). No names, ids or faces. `packRanToday` is null for a pack of 2 or fewer: with
 * their own run known, the count would name the other one.
 * `km.academy` (2026-12-30): the academy's km and member/active counts, an aggregate for every member. Null while 2 or fewer members
 * are academy, for the same reason.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const isStaff = caller.isSuperUser || caller.isStaff;
    const db = createServerClient();
    const choice = weekChoiceOf(request);
    const summary = await loadClubSummary(db, { isStaff, counts: new URL(request.url).searchParams.get('counts') === '1', athleteId: caller.viewingAsBy ? null : caller.athleteId, painEyes: (ids) => painEyes(db, caller, ids) }, new Date(), choice.startDay);
    return NextResponse.json({ ...summary, ...choice.echo });
  } catch (err: any) {
    console.error('GET /api/club/summary error:', errorCode(err));
    return NextResponse.json(internalErrorBody('failed'), { status: 500 });
  }
}
