import { firstPublishedAt } from '@/lib/plans/first-published';
import { withoutDraftsFor } from '@/lib/plans/scope';
import { israelToday, shiftWeekStart } from '@/lib/utils';
import { withServerTiming } from '@/lib/perf/server-timing';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { WEEKLY_PLANS_TAG } from '@/lib/plans/cache';
import { COACH_ID } from '@/lib/constants';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { planRowsFilter, prefersPlan, rowsForReader } from '@/lib/plans/scope';
import { ownWeekOnlyFrom } from '@/lib/watch/easy-hold';
import { pickedByHand } from '@/lib/plans/by-hand';
import { PlanNotRead } from '@/lib/plans/given-plan';
import { rethrowIfDynamicBailout } from '@/lib/dynamic-bailout';
import { getDisplayWeekStart, extractWorkouts, getWorkoutKm, buildWeekBreakdown, dedupeWorkoutsByDay } from '@/lib/plans/workout-parsing';
import { academyOnlyReader, isManualPlan, ownPlanRowsCount, withoutOwnRows } from '@/lib/plans/scope-server';
import { daySessionWorkouts, mergeDaySessions } from '@/lib/day-session/week-merge';
import { planCoachFor } from '@/lib/plans/plan-coach';
import { ownAcademyPack } from '@/lib/academy/own-pack';
import { todayChangeFor } from '@/lib/plans/today-change';
import { packNumberForAthlete } from '@/lib/plans/match-athlete-activities';
import { breakdownForLane } from '@/lib/plans/lane-breakdown';
import { hasNoGoal, NO_GOAL } from '@/lib/plans/no-pack-goal';
import { weekTargetRange } from '@/lib/plans/week-target';
import type { Lane } from '@/lib/academy/group-lane';
import { errorCode } from '@/lib/errors/swallowed';

// A coach pushes a new plan roughly once a week (weekly_plans has only 10
// rows total, live-verified), so a few minutes of staleness is invisible to
// athletes. Participates in Next's Data Cache instead of forcing dynamic
// rendering on every request. See src/lib/supabase/server.ts for how
// `revalidateSeconds` maps to the underlying fetch's cache behavior.
export const revalidate = 300;

async function handleGET(request: Request) {
  try {
    // The coach's training plan — club-internal, and every athlete reads it, so
    // requireMember rather than requireStaff. Same static-render trade as the
    // leaderboard: the plan queries stay cached for 300s.
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    // The group plan plus the caller's own academy week, never another
    // trainee's (lib/plans/scope.ts).
    const me = caller.athleteId;

    const supabase = createServerClient({ revalidateSeconds: 300, cacheTags: [WEEKLY_PLANS_TAG] });
    const now = new Date();
    // Plan week to display — rolls to next week after Saturday 20:00 Israel time.
    const currentWeekStart = getDisplayWeekStart(now);

    // Bounded to the most recent 20 plans — this dashboard only ever renders
    // the current/previous week plus recent history charts (volume trend,
    // long-run progression), none of which need the full all-time history.
    // Fetch newest-first so the LIMIT keeps the recent rows, then restore
    // ascending order for the rest of the function's week-over-week math.
    // The day sessions depend only on the week, not on anything read below, so they start in
    // the same round trip instead of after it (one DB hop off every Today/home open, native and
    // PWA alike). An academy-only reader's result is still discarded below, exactly as before —
    // and so is its failure: the read is settled here and only rethrown for a reader who would
    // have awaited it before, so a throw still means 500 for them and nothing for anyone else.
    // The caller's lane rides the same round trip: `weekTarget` is cut to it (Q-208). Settled
    // here; a failed read leaves `weekTarget` null (the client keeps `weekTotalMax`), never a 500.
    let ownUnread = false;
    let whoseUnread = false;
    const [{ data: plansDescRaw, error: plansError }, ownCounts, academyOnly, daySessionsAll, laneRead, ownFrom] = await Promise.all([
      supabase
        .from('weekly_plans')
        .select('id, week_start_date, parsed_workouts, status, created_at, athlete_id')
        .eq('coach_id', COACH_ID)
        .or(planRowsFilter(me))
        // Never a week after the displayed one (FX-2, 22.12): newest-first with only the LIMIT, 20 future
        // weeks (a season imported ahead, drafts + pushed copies) filled the page and the displayed week
        // fell off it, so this route said hasPlan:false while /api/plans/week?weekStart= had the plan.
        // Nothing below reads a later week: the displayed week, the one before it, and history.
        .lte('week_start_date', currentWeekStart)
        .order('week_start_date', { ascending: false })
        .limit(20),
      // A trainee who left the academy reads the club's week again (scope-server.ts).
      ownPlanRowsCount(me, () => { ownUnread = true; }),
      // An academy-only trainee (no club group) gets no club rows: their week is their own or none.
      academyOnlyReader(me, () => { whoseUnread = true; }),
      daySessionWorkouts(currentWeekStart, me).then((v) => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e })),
      me ? packNumberForAthlete(supabase as never, me, currentWeekStart).then((l) => ({ ok: true as const, lane: l as Lane | null }), () => ({ ok: false as const, lane: null })) : Promise.resolve({ ok: true as const, lane: null }),
      // On an easy week: after its last written week too, the pack's plan is not on their watch and not here.
      ownWeekOnlyFrom(createServerClient(), me),
    ]);
    const clubTheirs = (week: string) => ownFrom === null || week < ownFrom;
    // Not "no plan yet": a phone would keep that as its saved copy of the week.
    if (plansError) throw plansError;
    const plansDesc = plansDescRaw ? withoutDraftsFor(rowsForReader(withoutOwnRows(plansDescRaw, ownCounts), me, academyOnly), !!caller.isStaff || !!caller.isSuperUser, !academyOnly).filter((p) => p.athlete_id || clubTheirs(p.week_start_date)) : plansDescRaw;
    const plans = plansDesc ? [...plansDesc].reverse() : plansDesc;

    // Deduplicate plans by week: the caller's own week first, then 'pushed'
    const plansByWeek = new Map<string, typeof plans extends (infer T)[] | null ? T : never>();
    if (plans) {
      for (const plan of plans) {
        const existing = plansByWeek.get(plan.week_start_date);
        if (prefersPlan(plan, existing, me)) {
          plansByWeek.set(plan.week_start_date, plan);
        }
      }
    }
    // Staff see drafts, and a week written by hand is one: its club days are the published ones (lib/plans/by-hand.ts).
    // The displayed week not known is an error, as a failed read; an older one only leaves the charts.
    const { plans: uniquePlans, notRead } = await pickedByHand(supabase, Array.from(plansByWeek.values()));
    if (notRead.some((p) => p.week_start_date === currentWeekStart)) throw new PlanNotRead();

    // ONLY the displayed week's plan. There used to be a fallback here to
    // "whatever the newest plan is" when the displayed week had none — while
    // still returning `currentWeekStart` as the week it belonged to. Every
    // consumer maps `dailyDistances[].dayOfWeek` onto a real date, so an old
    // plan came back wearing this week's dates: the dashboard hero announced a
    // fortnight-old session as "today's workout", the RSVP labelled itself from
    // it, and the "new plan" badge fired off its `created_at`. Live-checked
    // 2026-09-05 — the newest plan was the week of 2026-08-23 and the fallback
    // was doing exactly this in production.
    //
    // `/api/plans/week` has always answered `hasPlan: false` for a week with no
    // plan; this route now agrees with it instead of inventing data.
    const currentPlan = uniquePlans.find(p => p.week_start_date === currentWeekStart);
    // Is this week the reader's own (written for them), not the club's? Said to the signed-in person about
    // themself only: never while an admin views somebody. Left out when it is not known whether their
    // own rows still count.
    const ownRow = !!me && currentPlan?.athlete_id === me;
    const ownPlan = !me || caller.viewingAsBy || (ownRow && ownUnread && !isManualPlan(currentPlan)) ? undefined : ownRow;
    // A one-day session the coach typed for a date this week, on a day the plan leaves empty,
    // is a session of the week like any other (lib/day-session/week-merge.ts).
    // The club's one-day sessions are not an academy-only trainee's either.
    let dayWorkouts: Awaited<ReturnType<typeof daySessionWorkouts>> = [];
    if (!academyOnly && clubTheirs(currentWeekStart)) {
      if (!daySessionsAll.ok) throw daySessionsAll.e;
      dayWorkouts = daySessionsAll.v;
    }
    // Whose week it is, was not read: the club's would be shown to a trainee who has none, and the app would save it (as in
    // plans/week). A week written for the reader is theirs whatever that read says.
    if (whoseUnread && !ownRow && (currentPlan || dayWorkouts.length)) throw new PlanNotRead();

    // Previous week = 7 days before the DISPLAYED week (keeps the delta correct
    // after the Saturday-evening rollover).
    const previousWeekStartStr = shiftWeekStart(currentWeekStart, -1);
    // Same rule as the current week, for the same reason: a delta against an
    // arbitrary older week is not a week-over-week delta. No previous plan means
    // no comparison, which `weekDelta` already expresses as 0 (the pill hides).
    const prevPlan = uniquePlans.find(p => p.week_start_date === previousWeekStartStr);
    // No pack = no goal, as in plans/week.
    const noGoal = hasNoGoal({ noPack: !!me && laneRead.ok && laneRead.lane === null, plan: currentPlan, caller });
    const lane: Lane | null = laneRead.ok ? laneRead.lane ?? (me && !noGoal ? 2 : null) : null;
    // Who wrote the displayed week's plan (X4): a staff author from the plan-builder versions, else null.
    const planCoachRead = planCoachFor(supabase as never, currentPlan?.id);
    const ownPackRead = me && ownPlan === true ? ownAcademyPack(createServerClient(), me) : Promise.resolve(null);
    const publishedRead = currentPlan?.status === 'pushed' ? firstPublishedAt(supabase as never, currentPlan) : Promise.resolve(null);
    // Switch native_today_screen: did the reader's own today change since it was published (lib/plans/today-change.ts). Not while an
    // admin views somebody, and not on a day whose workout is a one-day session, which is not of this plan.
    const today = israelToday(now);
    const todayChangeRead = me && ownPlan !== undefined && currentPlan && lane && !dayWorkouts.some((w) => w.daySession?.date === today)
      ? todayChangeFor(createServerClient() as never, supabase as never, me, currentPlan, lane, currentWeekStart, today) : Promise.resolve(null);

    // Per-day distances/types + every session of the displayed week — shared
    // with /api/plans/week so the Program page's arbitrary-week view can never
    // disagree with this dashboard chart's math.
    const { dailyDistances, sessions, typeDistribution, weekTotalMin, weekTotalMax, trainingDays } =
      buildWeekBreakdown(dayWorkouts.length ? mergeDaySessions(currentPlan?.parsed_workouts, dayWorkouts, !currentPlan?.athlete_id) : currentPlan?.parsed_workouts);

    // The week's target band for the CALLER's lane (weekTargetRange: prescribed short end → everything
    // at the long end), the same computation as the profile's planKm/planKmMax on /api/athletes/[id]/stats
    // (breakdownForLane), so השבוע and the profile print one plan number (Q-208). `weekTotalMax` above
    // stays the whole plan's ceiling for older builds. Null with no plan, or when the lane read failed.
    const laneTarget = laneRead.ok && !noGoal && (currentPlan || dayWorkouts.length)
      ? weekTargetRange({ hasPlan: true, ...breakdownForLane(currentPlan, lane, dayWorkouts) })
      : null;
    const weekTarget = laneTarget ? { min: laneTarget.min, max: laneTarget.max } : null;

    // Previous week volume
    let prevWeekTotal = 0;
    const prevWorkouts = dedupeWorkoutsByDay(extractWorkouts(prevPlan?.parsed_workouts));
    if (prevWorkouts.length > 0) {
      for (const w of prevWorkouts) {
        const km = getWorkoutKm(w);
        prevWeekTotal += (km.min + km.max) / 2;
      }
    }

    // Weekly volume history + long run progression (longest workout each
    // week) — merged into a single pass over uniquePlans since both derive
    // from the same per-plan extractWorkouts/getWorkoutKm work.
    const weeklyVolumes: Array<{ week: string; volume: number; weekNum: number }> = [];
    const longRunProgression: Array<{ week: string; distance: number }> = [];
    for (const plan of uniquePlans) {
      const workouts = dedupeWorkoutsByDay(extractWorkouts(plan.parsed_workouts));
      if (workouts.length === 0) continue;
      let vol = 0;
      let maxDist = 0;
      for (const w of workouts) {
        const km = getWorkoutKm(w);
        const avg = (km.min + km.max) / 2;
        vol += avg;
        if (avg > maxDist) maxDist = avg;
      }
      weeklyVolumes.push({
        week: plan.week_start_date,
        volume: Math.round(vol * 10) / 10,
        weekNum: weeklyVolumes.length + 1,
      });
      longRunProgression.push({
        week: plan.week_start_date,
        distance: Math.round(maxDist * 10) / 10,
      });
    }

    // Week-over-week delta
    const currentAvg = (weekTotalMin + weekTotalMax) / 2;
    // No plan this week is no comparison (0, the pill hides) — not a -100% "drop" against last week.
    const hasCurrent = !!currentPlan || dayWorkouts.length > 0;
    const weekDelta = hasCurrent && prevWeekTotal > 0 ? Math.round(((currentAvg - prevWeekTotal) / prevWeekTotal) * 100) : 0;

    return NextResponse.json({
      dailyDistances,
      weekTotalMin: Math.round(weekTotalMin * 10) / 10,
      weekTotalMax: Math.round(weekTotalMax * 10) / 10,
      // Additive (Q-208): `{ min, max }` of the caller's lane — see `laneTarget` above.
      weekTarget,
      ...(noGoal ? NO_GOAL : {}),
      weekDelta,
      prevWeekTotal: Math.round(prevWeekTotal * 10) / 10,
      // Whether the displayed week actually HAS a plan. Everything above is
      // zeroed/empty when it doesn't, so a client can tell "no plan pushed yet"
      // apart from "a rest week", and no client has to infer it from a total.
      hasPlan: !!currentPlan || dayWorkouts.length > 0,
      // Whether the week has a weekly plan of its own (not only one-day sessions) — the card's link.
      hasClubPlan: !!currentPlan,
      weeklyVolumes,
      longRunProgression,
      sessions,
      typeDistribution,
      currentWeekStart,
      trainingDays,
      // Lets the dashboard hero card show a "new workouts" badge for a
      // couple of days after the plan first went out.
      publishedAt: await publishedRead,
      // The coach who wrote this week's plan, `{ id, name }` — null when there is no plan, no
      // recorded author, or the author is not staff (lib/plans/plan-coach.ts). Additive.
      planCoach: await planCoachRead,
      // Additive: true / false, or left out when not known (see `ownPlan` above).
      ...(ownPlan === undefined ? {} : { ownPlan }),
      // Additive: `{ number, name }`, the reader's own academy pack. Only beside their own week; left out with no pack and when not read.
      ...await ownPackRead.then((ownPack) => (ownPack ? { ownPack } : {})),
      // Additive, switch native_today_screen: `{ date, changedAt, before }`. Left out when it is off, when nothing changed and when not known.
      ...await todayChangeRead.then((todayChange) => (todayChange ? { todayChange } : {})),
    });
  } catch (error) {
    rethrowIfDynamicBailout(error);
    console.error('Weekly dashboard error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to fetch weekly data', code: 'internal' }, { status: 500 });
  }
}

export const GET = withServerTiming(handleGET);
