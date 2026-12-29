import { firstPublishedAt } from '@/lib/plans/first-published';
import { youthHidesTarget } from '@/lib/youth/world';
import { withoutDraftsFor } from '@/lib/plans/scope';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { WEEKLY_PLANS_TAG } from '@/lib/plans/cache';
import { COACH_ID } from '@/lib/constants';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { pickPlan, planRowsFilter, isAcademyOnly, rowsForReader } from '@/lib/plans/scope';
import { pickedOneByHand } from '@/lib/plans/by-hand';
import { clubDaysByPack } from '@/lib/plans/pack-copies';
import { buildWeekBreakdown } from '@/lib/plans/workout-parsing';
import { ownPlanRowsCount, withoutOwnRows, YouthNotRead, youthPlanReader } from '@/lib/plans/scope-server';
import { laneWorkouts, type Lane } from '@/lib/academy/group-lane';
import { packOn, readPackHistory } from '@/lib/groups/pack-history';
import { hasNoGoal, NO_GOAL } from '@/lib/plans/no-pack-goal';
import { groupNumberForAthlete } from '@/lib/plans/match-athlete-activities';
import { daySessionWorkouts, mergeDaySessions } from '@/lib/day-session/week-merge';
import { requireTraineeAccess } from '@/lib/academy/pairing-server';
import { isCalendarDate } from '@/lib/calendar-date';
import { errorCode } from '@/lib/errors/swallowed';
import { ownWeekOnlyFrom } from '@/lib/watch/easy-hold';

export const dynamic = 'force-dynamic';

/**
 * Structured breakdown for ONE arbitrary week — the Program page's native
 * training view (replacing the raw PDF iframe). Unlike `/api/dashboard/weekly`
 * (always the currently-displayed week, used by the dashboard chart), this
 * takes a `weekStart` query param so the Program page's week-picker can fetch
 * any past/future week's `weekly_plans` row. `hasPlan: false` tells the
 * frontend to fall back to the `program_weeks` PDF for that week, since not
 * every week has AI-parsed structured data.
 *
 * `lane=mine` (the profile's week card, 2026-10-17): the caller's own pace lane —
 * or `lane=<athleteId>` for a teammate's profile —
 * their pack on that week — instead of lane 1, so the kilometres and paces are the
 * ones they were asked to run. A trainee's own academy plan is already theirs and
 * is returned as is. Without the param nothing changes for the Program page.
 * A teammate who trains in the academy with no pack has no club week: another member is
 * answered "no plan". Staff read what they did.
 */
export async function GET(req: NextRequest) {
  try {
    // Club-wide training content — every athlete's Program page reads it, so
    // membership is the bar, not staff. Gate before the 400 so an outsider
    // can't distinguish "bad param" from "not allowed".
    const { denied, caller } = await resolveVerifiedCaller(req);
    if (denied) return denied;

    const weekStart = req.nextUrl.searchParams.get('weekStart');
    if (!weekStart || !isCalendarDate(weekStart)) {
      return NextResponse.json({ error: 'weekStart (YYYY-MM-DD) is required' }, { status: 400 });
    }

    const supabase = createServerClient({ revalidateSeconds: 300, cacheTags: [WEEKLY_PLANS_TAG] });
    // `lane=<athleteId>` (a teammate's profile, 2026-10-18): that athlete's pace lane of the
    // CLUB week. Never their own academy plan — only the caller's own rows are ever read.
    const laneParam = req.nextUrl.searchParams.get('lane');
    const forOther = !!laneParam && laneParam !== 'mine' && /^[0-9a-f-]{36}$/i.test(laneParam) && laneParam !== caller.athleteId;
    const laneOf = forOther ? laneParam : laneParam === 'mine' ? caller.athleteId : null;
    // `&academy=1` (academy-dash.html, the trainee's full picture): their coach or the academy
    // manager reads the trainee's OWN week — the personal plan they write. Anyone else, or a
    // refused check, falls back to the club week below.
    let asTrainee: string | null = null;
    if (forOther && req.nextUrl.searchParams.get('academy') === '1') {
      const access = await requireTraineeAccess(req, laneParam as string);
      // Not read is not refused: the club's week would be shown to the coach as this trainee's.
      if (access.denied && access.denied.status >= 500) return access.denied;
      if (!access.denied) asTrainee = laneParam;
    }
    // Y6: a U21 youth's lane is not there for an adult (nor another athlete's for a youth).
    if (forOther && !asTrainee && (await youthHidesTarget(createServerClient(), caller, laneParam))) {
      return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
    }
    const whose = asTrainee ?? caller.athleteId;
    const visitor = forOther && !asTrainee && !caller.isStaff && !caller.isSuperUser;
    // A week can have more than one row (e.g. a draft + a pushed version) —
    // prefer 'pushed', same precedence as /api/dashboard/weekly.
    // Everything this answer may need goes out at once (it was three waves in a row, on
    // every home and feed open): the row that says academy-only, the day sessions and the
    // reader's lane are read alongside the plan rows, and dropped when they turn out unused.
    const [{ data: rowsRaw, error: rowsError }, ownCounts, whoseRead, daySessionsAll, laneRead, whoseYouth, ownFrom, visitedRead] = await Promise.all([
      supabase
        .from('weekly_plans')
        .select('id, parsed_workouts, status, created_at, athlete_id')
        .eq('coach_id', COACH_ID)
        .or(planRowsFilter(whose))
        .eq('week_start_date', weekStart),
      // A trainee who left the academy reads the club's week again (scope-server.ts).
      ownPlanRowsCount(whose),
      laneParam ? supabase.from('athletes').select('is_academy, group_id').eq('id', whose).maybeSingle() : Promise.resolve(null),
      // Thrown below only for a reader whose week they are part of, as in /api/dashboard/weekly.
      daySessionWorkouts(weekStart, forOther ? laneParam : caller.athleteId).then((v) => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e })),
      // Settled here and thrown only where the lane is used: a week of their own does not need it.
      laneOf ? groupNumberForAthlete(supabase, laneOf, weekStart).then((v) => ({ ok: true as const, v: v as Lane }), (e: unknown) => ({ ok: false as const, e })) : Promise.resolve(null),
      // A youth's week is only their own rows, on the Program page too (Y2, scope-server.ts).
      youthPlanReader(whose),
      // On an easy week: after its last written week too, the pack's plan is not on their watch and not here.
      !forOther || asTrainee ? ownWeekOnlyFrom(createServerClient(), whose) : Promise.resolve(null),
      visitor ? supabase.from('athletes').select('is_academy, group_id').eq('id', laneParam as string).maybeSingle() : Promise.resolve(null),
    ]);
    // Not `hasPlan: false`: that says the coach wrote nothing, and a phone keeps it as its saved copy.
    if (rowsError) throw rowsError;
    const noPlan = { hasPlan: false, hasClubPlan: false, weekStart, dailyDistances: [], sessions: [], typeDistribution: {}, weekTotalMin: 0, weekTotalMax: 0, trainingDays: 0 };
    // The club's week is not theirs, and their own is not for a visitor. Not known whose it is: an error, as below.
    if (visitedRead?.error) throw visitedRead.error;
    if (isAcademyOnly(visitedRead?.data)) return NextResponse.json(noPlan);
    // No pack: no list is theirs. Null, and the week with every pack's pace, as the page that shows them all; lane 2 was pack 2's paces called their own. Only `mine`: the pack page reads a pack's week through a member, by its number.
    const noPack = laneParam === 'mine' && !!whoseRead?.data && 'group_id' in whoseRead.data && whoseRead.data.group_id === null
      // Out of a pack since the week began: it is still that pack's week. Moves not read: an error, as for the lane.
      && !packOn(await readPackHistory(supabase, [whose as string], { orThrow: true }), null, weekStart);
    // Pack not read: an error, because every screen draws a missing lane as the middle pack.
    const readLane = (): Lane | null => {
      if (noPack) return null;
      if (laneRead && !laneRead.ok) throw laneRead.e;
      return laneRead?.v ?? null;
    };
    // An academy-only trainee's "my week" (their own card, or their coach's `&academy=1` read)
    // is only the week their coach writes — never the club's rows or day sessions.
    // Their row not read: whose week it is, is not known, and the club's would be shown to a trainee who has none.
    const ownWeek = !forOther || !!asTrainee;
    if (ownWeek && !whoseYouth && whoseRead?.error) throw whoseRead.error;
    const academyOnly = ownWeek && (isAcademyOnly(whoseRead?.data) || !!whoseYouth || (ownFrom !== null && weekStart >= ownFrom));
    // Not known whether they are a youth: an error, never the club's week and never "no plan".
    if (ownWeek && whoseYouth === null && !academyOnly) throw new YouthNotRead();
    /**
     * `myPack`: the pack the caller is in on that week, where `lane` says none (no plan, a week of their own, a week their pack has nothing in).
     * It says "you are in a pack" and nothing about the paces: `lane` stays null there because the week's paces are not that pack's.
     * Left out, never null: for a trainee with no pack, a youth, somebody on an easy week, and when it is not known.
     */
    const myPack = async (): Promise<{ myPack?: Lane }> => {
      if (laneParam !== 'mine' || academyOnly || ownFrom !== null || !laneRead?.ok || !whose) return {};
      const current = (whoseRead?.data as { group_id?: string | null } | null | undefined)?.group_id ?? null;
      const history = await readPackHistory(supabase, [whose], { orThrow: true }).catch(() => null);
      return history && packOn(history, current, weekStart) ? { myPack: laneRead.v } : {};
    };
    const rows = forOther && !asTrainee ? (rowsRaw || []).filter((r) => !r.athlete_id) : rowsForReader(withoutOwnRows(rowsRaw, ownCounts), whose, academyOnly);

    // The caller's own academy week first, never another trainee's (lib/plans/scope.ts).
    // Staff see drafts, and a week written by hand is one: its club days are the published ones (lib/plans/by-hand.ts).
    const plan = await pickedOneByHand(supabase, pickPlan(withoutDraftsFor(rows, !!caller.isStaff || !!caller.isSuperUser, !academyOnly), whose), weekStart);

    // One-day sessions on days the plan leaves empty are the week's too (lib/day-session/week-merge.ts).
    if (!academyOnly && !daySessionsAll.ok) throw daySessionsAll.e;
    const dayWorkouts = academyOnly || !daySessionsAll.ok ? [] : daySessionsAll.v;
    if (!plan) {
      if (dayWorkouts.length) {
        // One-day sessions carry every pack's pace, so the reader's lane is what picks
        // theirs (lib/home/today.ts packPaces). `lane: null` here made home and the
        // day-before card show pack 2's pace to packs 1 and 3 on a week with no plan.
        const dayLane = readLane();
        return NextResponse.json({ hasPlan: true, hasClubPlan: false, weekStart, publishedAt: null, lane: dayLane, ownPlan: false, ...buildWeekBreakdown({ workouts: dayWorkouts }) });
      }
      return NextResponse.json({ ...noPlan, ...(await myPack()) });
    }

    let parsed = plan.parsed_workouts;
    let lane: Lane | null = null;
    if (laneOf && !plan.athlete_id && !noPack) {
      const mine = readLane() as Lane;
      lane = mine;
      const workouts = laneWorkouts(plan.parsed_workouts, mine);
      // An empty lane would read as "no plan"; lane 1's week is better than none.
      if (workouts.length) parsed = { workouts };
      else lane = null;
    }
    // Written by hand for them: the club's other days are their pack's, as on the watch.
    const handCopies = laneOf && plan.athlete_id && !noPack && !academyOnly ? clubDaysByPack(plan.parsed_workouts) : null;
    if (handCopies) {
      lane = readLane() as Lane;
      parsed = { workouts: handCopies[`group${lane}`].workouts };
    }

    const breakdown = buildWeekBreakdown(dayWorkouts.length ? mergeDaySessions(parsed, dayWorkouts, !plan.athlete_id) : parsed);
    // Lets the frontend show a "New" badge for a couple of days after the
    // plan first went out — not athlete-specific (no per-athlete read state
    // exists), but a reasonable proxy since a coach typically pushes once.
    const publishedAt = plan.status === 'pushed' ? await firstPublishedAt(supabase, plan) : null;
    return NextResponse.json({ hasPlan: true, hasClubPlan: true, weekStart, publishedAt, lane, ...(lane === null ? await myPack() : {}), ownPlan: !!plan.athlete_id, ...breakdown,
      ...(hasNoGoal({ noPack, plan, caller }) ? { ...NO_GOAL, weekRequiredMin: 0, weekRequiredMax: 0 } : {}) });
  } catch (error) {
    console.error('Plan week error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to fetch week plan' }, { status: 500 });
  }
}
