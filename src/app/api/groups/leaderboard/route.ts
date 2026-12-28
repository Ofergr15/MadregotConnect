import { cancelledEvents, cancelledForShow } from '@/lib/events/cancelled';
import { isRunType } from '@/lib/activities/sport';
import { NextResponse } from 'next/server';
import { unstable_cache } from 'next/cache';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { pendingAthleteIds } from '@/lib/auth/pending-athletes';
import { isTestCaller } from '@/lib/athletes/test-caller-scope';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { clubHiddenIds } from '@/lib/youth/world';
import { leaderboardOptOutIds } from '@/lib/records/opt-out';
import { rethrowIfDynamicBailout } from '@/lib/dynamic-bailout';
import { activityWeekStart, computeWeekStreak, israelDateAnchor, weekStartOn } from '@/lib/utils';
import { DEFAULT_WEEK, PLAN_WEEK, weekChoiceOf, type WeekChoice } from '@/lib/week-choice';
import { fetchAllRowsParallel } from '@/lib/supabase/paginate';

import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { internalErrorBody } from '@/lib/api-error';
import { km1, periodTotalsByAthlete } from '@/lib/activities/period-totals';
import { emptyLastWeek, groupDayKmFor, lastWeekFor } from '@/lib/groups/board-days';
import { errorCode } from '@/lib/errors/swallowed';
/** The columns the streak and monthly boards derive from. */
interface HistoryRow {
  athlete_id: string;
  activity_type: string | null;
  distance: number | null;
  duration: number | null;
  start_time: string;
}

// Weekly totals — a short staleness window is invisible to users, so this
// route participates in Next's Data Cache instead of forcing dynamic
// rendering on every request. See src/lib/supabase/server.ts for how
// `revalidateSeconds` maps to the underlying fetch's cache behavior.
//
// Reading the caller's session below means the ROUTE is no longer statically
// prerendered (it was ○ in the build output, now ƒ). The expensive part is
// unaffected: `revalidateSeconds: 60` caches the three Supabase queries in the
// Data Cache, so a burst of athletes opening the leaderboard still costs one
// round of DB work per minute — only the ranking arithmetic is per-request.
export const revalidate = 60;

// Qualifying "run" activity types for the streak metric — matches
// /api/athletes/summary's weekStreak so the leaderboard and the personal
// momentum card never disagree about what counts as a run.

interface LeaderboardEntry {
  id: string;
  name: string;
  groupId: string | null;
  gender: 'male' | 'female' | null;
  distanceKm: number;
  runs: number;
  durationMin: number;
  weekStreak: number;
  monthlyKm: number;
  monthlyRuns: number;
  eventCount: number;
}

/** First day of `now`'s calendar month as YYYY-MM-DD. Callers pass an
 * Israel-anchored date, so this is the Israel month. Built by string, not via
 * toISOString() on a local-midnight Date — that re-expresses midnight in UTC
 * and lands on the last day of the PREVIOUS month in any positive-offset zone. */
function monthStartIso(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
}

/**
 * The whole computation, club-wide and the same for every member — so it runs once
 * per two minutes, not once per open (measured 2026-10-20: 42 sequential page reads of
 * the club's run history, 14.6 s; the feed's pack strip and the weekly card both ask).
 */
async function computeLeaderboard(choice: WeekChoice) {
  const supabase = createServerClient({ revalidateSeconds: 60 });
  // Israel's calendar day, not the server's UTC one — see israelDateAnchor.
  const now = israelDateAnchor();
  // Monday-based activity week (re-split from the plan week 2026-09-09), so the
  // weekly km here is the same figure the athlete's watch reports. `week=plan`: Sunday.
  const weekStart = weekStartOn(now, choice.startDay);

  // The test-account ids don't depend on the roster: asked beside it (task 309).
  // Test accounts + U21 youth (migration 414): neither is on the shared club board.
  const testRead = clubHiddenIds(supabase, testAccountIds(supabase));
  testRead.catch(() => {});
  const pendingRead = pendingAthleteIds(supabase);
  const { data: athletesRaw, error: athError } = await supabase
    .from('athletes')
    .select('id, name, group_id, gender, status')
    .eq('coach_id', COACH_ID)
    .eq('status', 'active');

  if (athError) throw athError;
  // Test accounts (migration 201) never enter the club ranking. This is computed
  // once and cached for every viewer, so they are dropped for staff too.
  const testIds = await testRead;
  // Unapproved runners (#77) aren't on the club board either — cached for every viewer, so for nobody.
  const pending = await pendingRead;
  const athletes = (athletesRaw || []).filter(a => !testIds.has(a.id) && !pending.has(a.id));

  const athleteIds = (athletes || []).map(a => a.id);

  if (athleteIds.length === 0) {
    return {
      leaderboard: [], leaderboardByStreak: [], leaderboardByRuns: [], leaderboardMonthly: [], leaderboardByEvents: [],
      groupLeaderboards: {}, weekStart, monthStart: monthStartIso(now),
      groupDayKm: {}, lastWeek: emptyLastWeek(weekStart), ...choice.echo,
    };
  }

  const monthStart = monthStartIso(now);

  // Three independent queries: this week's totals (distance/runs/duration),
  // each athlete's full run history (streak + monthly totals both derive
  // from this one fetch), and all-time event registrations.
  const [weeklyRes, history, eventRegRes] = await Promise.all([
    supabase
      .from('athlete_activities')
      .select('athlete_id, distance, duration, start_time').or(RUNS_ONLY_OR)
      .in('athlete_id', athleteIds)
      .gte('start_time', weekStart),
    // Paged, and this one was doing real damage unpaged. PostgREST caps a
    // response at 1000 rows and says nothing about it; `athlete_activities`
    // holds 30,278 rows across the club, so this read was returning 3% of the
    // history that both the streak board and the monthly board are computed
    // from. With no `.order()` the thousand rows it kept were arbitrary and not
    // even stable between two calls.
    //
    // Measured on prod 2026-09-13: the monthly board totalled 29.6 km for
    // September against a real 3,733.0 km — every athlete reading ~0 for the
    // month — and 4 of 19 athletes were missing from the slice entirely, so
    // they ranked with streak 0 and 0 km no matter what they ran. Streaks for
    // the rest broke wherever the arbitrary slice happened to leave a gap.
    fetchAllRowsParallel<HistoryRow>((from, to) =>
      supabase
        .from('athlete_activities')
        .select('athlete_id, activity_type, distance, duration, start_time')
        .in('athlete_id', athleteIds)
        .order('start_time', { ascending: true })
        .order('id')
        .range(from, to)
        .returns<HistoryRow[]>(),
    ),
    supabase
      .from('event_registrations')
      .select('athlete_id, event_id')
      .in('athlete_id', athleteIds)
      .neq('status', 'cancelled'),
  ]);

  if (weeklyRes.error) throw weeklyRes.error;
  // event_registrations (migration 055) may not be applied yet — event
  // participation just degrades to 0 for everyone rather than failing the
  // whole leaderboard.
  const allRegs = (eventRegRes.error ? [] : (eventRegRes.data || [])) as Array<{ athlete_id: string; event_id: string }>;
  // An event that was cancelled is nobody's participation.
  const off = allRegs.length ? await cancelledForShow(() => cancelledEvents(supabase as never)) : new Map();
  const eventRegs = allRegs.filter((r) => !off.has(r.event_id));

  const athleteStats = new Map<string, { distance: number; runs: number; duration: number }>();
  for (const act of (weeklyRes.data || [])) {
    const existing = athleteStats.get(act.athlete_id) || { distance: 0, runs: 0, duration: 0 };
    existing.distance += act.distance || 0;
    existing.runs += 1;
    existing.duration += act.duration || 0;
    athleteStats.set(act.athlete_id, existing);
  }

  const eventCountByAthlete = new Map<string, number>();
  for (const reg of eventRegs) {
    eventCountByAthlete.set(reg.athlete_id, (eventCountByAthlete.get(reg.athlete_id) || 0) + 1);
  }

  // Bucket each athlete's qualifying runs (isRunType, distance>0) by
  // activity-week, mirroring /api/athletes/summary's byWeek map — then hand
  // each athlete's set of week-keys to the shared computeWeekStreak helper.
  const weeksByAthlete = new Map<string, Set<string>>();
  for (const act of history) {
    if (!((act.distance ?? 0) > 0) || !isRunType(act.activity_type)) continue;
    const weeks = weeksByAthlete.get(act.athlete_id) || new Set<string>();
    weeks.add(activityWeekStart(act.start_time, choice.startDay));
    weeksByAthlete.set(act.athlete_id, weeks);
  }
  // This calendar month (Israel) through the shared year/month helper (task 256): the same
  // qualifying-run rule and the same month the profile's tile uses, both ends bounded.
  const monthlyByAthlete = periodTotalsByAthlete(
    history.map((a) => ({ ...a, distance: a.distance ?? 0, duration: a.duration ?? 0 })),
    { month: monthStart.slice(0, 7) },
  );

  const entries: LeaderboardEntry[] = (athletes || []).map(a => {
    const stats = athleteStats.get(a.id) || { distance: 0, runs: 0, duration: 0 };
    const weeks = weeksByAthlete.get(a.id);
    const monthly = monthlyByAthlete.get(a.id) || { meters: 0, runs: 0 };
    return {
      id: a.id,
      monthlyKm: km1(monthly.meters),
      monthlyRuns: monthly.runs,
      eventCount: eventCountByAthlete.get(a.id) || 0,
      name: a.name,
      groupId: a.group_id,
      gender: a.gender,
      distanceKm: Math.round(stats.distance / 100) / 10,
      runs: stats.runs,
      durationMin: Math.round(stats.duration / 60),
      weekStreak: weeks ? computeWeekStreak(weeks, now, choice.startDay) : 0,
    };
  });

  // Opted out of the boards (migration 195; round 8, task 213): off every named club
  // ranking below. They still count in their pack's breakdown (groupLeaderboards),
  // which the pack card sums and matches by member id — see the owner question in #213.
  const optedOut = await leaderboardOptOutIds(supabase, athleteIds);
  const ranked = entries.filter(a => !optedOut.has(a.id));
  const byDistance = entries
    .filter(a => a.distanceKm > 0)
    .sort((a, b) => b.distanceKm - a.distanceKm);

  // Three ranked views of the same entries, one per metric, so the UI can
  // switch tabs instantly without a refetch.
  const leaderboard = ranked
    .filter(a => a.distanceKm > 0)
    .sort((a, b) => b.distanceKm - a.distanceKm);
  const leaderboardByStreak = ranked
    .filter(a => a.weekStreak > 0)
    .sort((a, b) => b.weekStreak - a.weekStreak || b.distanceKm - a.distanceKm);
  const leaderboardByRuns = ranked
    .filter(a => a.runs > 0)
    .sort((a, b) => b.runs - a.runs || b.distanceKm - a.distanceKm);
  const leaderboardMonthly = ranked
    .filter(a => a.monthlyKm > 0)
    .sort((a, b) => b.monthlyKm - a.monthlyKm);
  const leaderboardByEvents = ranked
    .filter(a => a.eventCount > 0)
    .sort((a, b) => b.eventCount - a.eventCount || b.distanceKm - a.distanceKm);

  // Group breakdown stays distance-based (squad-total km card on the Groups
  // page) — the metric tabs only apply to the flat "Overall" ranking.
  const groupLeaderboards: Record<string, LeaderboardEntry[]> = {};
  for (const entry of byDistance) {
    if (entry.groupId) {
      if (!groupLeaderboards[entry.groupId]) {
        groupLeaderboards[entry.groupId] = [];
      }
      groupLeaderboards[entry.groupId].push(entry);
    }
  }

  // Stacked day bars and the Monday "new week" line (additive, day 13.12 #12): from the rows
  // already read — this week's runs and the history — over the same roster as the packs.
  const groupOf = new Map<string, string | null>(athletes.map(a => [a.id as string, (a.group_id as string | null) ?? null]));
  const groupDayKm = groupDayKmFor(
    (weeklyRes.data || []) as Array<{ athlete_id: string; distance: number | null; start_time: string }>, groupOf, weekStart,
  );
  const lastWeek = lastWeekFor(history, groupOf, weekStart);

  return {
    leaderboard, leaderboardByStreak, leaderboardByRuns, leaderboardMonthly, leaderboardByEvents,
    groupLeaderboards, weekStart, monthStart, groupDayKm, lastWeek, ...choice.echo,
  };
}

// The board is shared by every member, so the week choice must be in the cache key: one key for
// both would hand a Monday board to `week=plan`, or a Sunday board to an older build.
const cachedMonday = unstable_cache(() => computeLeaderboard(DEFAULT_WEEK), ['groups-leaderboard-v2'], { revalidate: 120 });
const cachedSunday = unstable_cache(() => computeLeaderboard(PLAN_WEEK), ['groups-leaderboard-v2', 'week-plan'], { revalidate: 120 });
/** The cached answer; computed directly where there is no Next cache (tests, scripts). */
async function cachedLeaderboard(choice: WeekChoice) {
  try {
    return await (choice.plan ? cachedSunday() : cachedMonday());
  } catch (err) {
    if (err instanceof Error && /incrementalCache missing/.test(err.message)) return computeLeaderboard(choice);
    throw err;
  }
}

export async function GET(request: Request) {
  try {
    // Club-internal: every member legitimately sees the leaderboard, but it's
    // the whole active roster by name with each person's weekly distance, run
    // count, streak and monthly volume — a training log for ~20 named people,
    // which was readable by anyone who knew the URL.
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;

    const [board, testCaller] = await Promise.all([cachedLeaderboard(weekChoiceOf(request)), isTestCaller(createServerClient({ revalidateSeconds: 60 }), caller)]);
    // App Review (01.12): the cached board is real members only (test accounts are taken out
    // before the cache), so a test-account caller gets every ranking empty — never a real name.
    if (testCaller) {
      return NextResponse.json({
        ...board, leaderboard: [], leaderboardByStreak: [], leaderboardByRuns: [], leaderboardMonthly: [], leaderboardByEvents: [], groupLeaderboards: {},
        groupDayKm: {}, lastWeek: emptyLastWeek(board.weekStart),
      });
    }
    return NextResponse.json(board);
  } catch (error: any) {
    rethrowIfDynamicBailout(error);
    console.error('Leaderboard error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}
