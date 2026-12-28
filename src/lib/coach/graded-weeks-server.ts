/**
 * Every runner's plan weeks, graded — the read the staff grids share (TP-VS-MADREGOT §2).
 *
 * The same reads and the same grading as `computeRoster` (roster-server.ts), for any
 * span of plan weeks and only the runners a staff caller may see:
 *
 *  - plans: the runner's own week, else the club's shared week (`runnerWeekReader`, as the
 *    runner's watch had it, by the pack they were in that day; `plannedForWeek`); sessions before the runner joined are dropped;
 *  - runs: `athlete_activities` in the span, paged (`fetchAllRows`), twins removed;
 *  - grading: `assessWeek` with the club's tolerances (or the member's pace band) and the
 *    matcher's attribution (`activity_plan_matches`).
 *
 * Nothing here decides a colour or a flag; the callers do (pure, tested).
 */

import { knownAway, type AwayDays, type Break } from '@/lib/athletes/away';
import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';
import { activityLocalDateStr, addDaysToDateStr, israelToday, memberPackName, resolveGroup } from '@/lib/utils';
import { dayLateSince, lateRuns, runsOfWeek } from '@/lib/plan-execution/day-late';
import { joinWeek, piecesSince } from '@/lib/plan-execution/pieces';
import { assessWeek, type ActualActivity, type PlannedWorkout, type WeekAdherence } from '@/lib/academy/adherence';
import { extractWorkouts, plannedForWeek } from '@/lib/academy/report';
import { otherRows, secondWorkouts, type OtherRow } from '@/lib/academy/same-day';
import { oneWorkPace } from '@/lib/academy/week-board';
import { runnerWeekReader } from '@/lib/academy/pack-week';
import { loadPackMoves } from '@/lib/groups/pack-moves';
import { loadShownPacks } from '@/lib/academy/book-server';
import { paceBandTolerancesFor } from '@/lib/pace-band/server';
import { loadAcademySettings } from '@/lib/academy/settings-server';
import { keptCopies, matchesOfKept } from '@/lib/academy/twins';
import { noClubWeekFor } from '@/lib/plans/club-week';
import { planOutsideFrom } from '@/lib/watch/monitor-only';
import { givenPlans } from '@/lib/plans/given-plan';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { youthAthleteIds } from '@/lib/youth/world';
import { isMissingMatchesTable } from '@/lib/plans/match-athlete-activities';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { inScope } from '@/lib/academy/staff-scope';
import { coachWeeksFirst } from '@/lib/plans/scope-server';
import { normalizeAvailability, type Availability } from './attention';
import { joinedOn, plannedSince } from '@/lib/athletes/joined';
import { isRosterMember, readAthletes, type AthleteRow } from './roster-server';

type Db = ReturnType<typeof createServerClient>;

export interface GradedWeek {
  week: string;
  planned: PlannedWorkout[];
  adh: WeekAdherence;
  /** The other workouts of the days with two, in a week of their own (academy/same-day.ts); `adh` keeps one a day. */
  others?: OtherRow[];
  /** With `others`: by date, every workout of such a day as written, each a list of its parts. */
  apart?: ReadonlyMap<string, ParsedWorkout[][]>;
  /** Not known which pack's paces are theirs: done or missed is true, how well is not said. */
  noGrade: boolean;
  /** Nor how many km that is. */
  noKmShare: boolean;
  /** With `paces`: the keys of the workouts whose every work step asks for one pace (academy/week-board.ts oneWorkPace). */
  onePace?: ReadonlySet<string>;
}

export interface GradedRunner {
  id: string;
  name: string;
  avatarUrl: string | null;
  /** 1..3, or null for no club pack. */
  squad: number | null;
  pack: string | null;
  groupId: string | null;
  /** An academy trainee: a list for the club's coaches does not name them where the app does not. */
  academy?: boolean;
  availability: Availability;
  /** A break with days, on or ahead. Its kind is for whoever may know it (lib/athletes/away): a list shows only the days. */
  break?: Break | null;
  /** The day `availability` last changed (Israel); absent = never. */
  availabilitySince?: string;
  /** The last time away that is still written. */
  away?: AwayDays;
  joined: string | null;
  weeks: GradedWeek[];
  /** Every run in the span (twins removed), by the runner's local date. `start` = the stored start_time. */
  runs: Array<ActualActivity & { start: string }>;
}

interface PlanRow { id: string; athlete_id?: string | null; status?: string | null; week_start_date: string; parsed_workouts: unknown; created_at: string }
interface ActivityRow {
  id: string;
  athlete_id: string;
  start_time: string;
  distance: number;
  duration: number;
  moving_duration: number | null;
  average_pace: number | null;
  average_hr: number | null;
  activity_type: string | null;
  source: string | null;
}
interface MatchRow { athlete_id: string; weekly_plan_id: string; workout_key: string; activity_id: string }

/** `.in('status', statuses)` when given (typed loosely: the builder's own generics recurse too deep). */
function withStatuses<Q>(q: Q, statuses?: readonly string[]): Q {
  if (!statuses?.length) return q;
  return (q as unknown as { in: (column: string, values: readonly string[]) => Q }).in('status', statuses);
}

export interface GradedWeeksOptions {
  /** Plan weeks (Sundays), oldest first. */
  weeks: string[];
  /** Runs read up to this local date (inclusive); later days have none to read. */
  runsTo: string;
  /** `staffAthleteScope`: null = the whole club. */
  scope: Set<string> | null;
  /** Only this pack (groups.id). */
  groupId?: string | null;
  /** Only plans in these states (e.g. PLAN_STATUSES: a draft is the coach mid-edit). Unset = every state, as the roster. */
  statuses?: readonly string[];
  /**
   * One runner's own page, not a grid of many: plans or groups that were not read are an error, never "no plan", and
   * who has no club week that week (plans/club-week.ts) is not graded against it, here as in the grids.
   */
  strict?: boolean;
  /** The caller says something of a person by who is on a break: availability that was not read is an error, never "active". */
  needsAvailability?: boolean;
  /** Each week with its `onePace`. */
  paces?: boolean;
}

/**
 * The runners in scope with their weeks graded. Runners out of scope are never read past
 * the athlete list: their plans, runs and matches are not fetched.
 */
export async function loadGradedWeeks(db: Db, opts: GradedWeeksOptions): Promise<GradedRunner[]> {
  const { weeks, scope } = opts;
  if (!weeks.length) return [];
  const spanFrom = weeks[0];
  const spanTo = addDaysToDateStr(weeks[weeks.length - 1], 6);
  const runsTo = opts.runsTo < spanTo ? opts.runsTo : spanTo;

  const [{ rows: athleteRows, availability: availabilityAvailable, availabilityError }, groupsRes, sharedRes, settings, packs, since, lateSince] = await Promise.all([
    readAthletes(db, opts.runsTo),
    db.from('groups').select('id, name'),
    withStatuses(db
      .from('weekly_plans')
      .select('id, athlete_id, status, week_start_date, parsed_workouts, created_at')
      .eq('coach_id', COACH_ID)
      .in('week_start_date', weeks)
      .is('athlete_id', null), opts.statuses)
      .order('created_at', { ascending: false }),
    loadAcademySettings(),
    loadShownPacks(db, { orThrow: opts.strict }),
    piecesSince(db),
    dayLateSince(db),
  ]);
  if (opts.needsAvailability && availabilityError) throw availabilityError;
  const athletes = inScope(athleteRows.filter(isRosterMember), scope, (a) => a.id)
    .filter((a) => !opts.groupId || a.group_id === opts.groupId);
  const ids = athletes.map((a) => a.id);
  if (!ids.length) return [];

  if (opts.strict && (sharedRes.error || groupsRes.error)) throw sharedRes.error || groupsRes.error;

  const groupNames = new Map<string, string>(((groupsRes.data || []) as Array<{ id: string; name: string }>).map((g) => [g.id, g.name]));
  const sharedByWeek = new Map<string, PlanRow>();
  // A plan read that failed is not "no plan", and a failed own week must not be graded as the club's.
  if (sharedRes.error && !isMissingTable(sharedRes.error) && !isMissingColumn(sharedRes.error, 'athlete_id')) throw sharedRes.error;
  // A draft nobody was sent is not the club's week (as in computeRoster). `statuses` already asked for sent rows only.
  const sharedRows = (sharedRes.data || []) as unknown as PlanRow[];
  for (const p of opts.statuses?.length ? sharedRows : await givenPlans(db, sharedRows)) if (!sharedByWeek.has(p.week_start_date)) sharedByWeek.set(p.week_start_date, p);

  // start_time holds the athlete's local wall clock as UTC (activityLocalDateStr): read as written.
  const [tolerancesFor, moves, youth, outside, indivRows, actRows] = await Promise.all([
    paceBandTolerancesFor(db, settings.tolerances, ids),
    loadPackMoves(db, ids),
    youthAthleteIds(db),
    planOutsideFrom(db, ids),
    fetchAllRows<PlanRow>((a, b) => withStatuses(db
      .from('weekly_plans')
      .select('id, athlete_id, week_start_date, parsed_workouts, created_at, status')
      .in('athlete_id', ids)
      .in('week_start_date', weeks), opts.statuses)
      .order('created_at', { ascending: false })
      .order('id')
      .range(a, b)).catch((e): PlanRow[] => { if (opts.strict || !isMissingColumn(e, 'athlete_id')) throw e; return []; }),
    runsTo < spanFrom ? Promise.resolve([] as ActivityRow[]) : fetchAllRows<ActivityRow>((a, b) => db
      .from('athlete_activities')
      .select(('id, athlete_id, start_time, distance, duration, moving_duration, average_pace, average_hr, activity_type, source' + (since ? ', garmin_workout_id' : '')) as '*') // '*' for the types only: they cannot read a list that is put together
      .in('athlete_id', ids)
      .gte('start_time', `${spanFrom}T00:00:00Z`)
      .lte('start_time', `${lateSince ? addDaysToDateStr(runsTo, 1) : runsTo}T23:59:59Z`)
      .order('id')
      .range(a, b)),
  ]);

  // Whose the club's week is goes by the pack of that week: with the moves unread there is no answer.
  if (moves.error) throw moves.error;
  // The club's week is not an academy-only trainee's or a youth's (lib/plans/club-week.ts).
  const noClub = noClubWeekFor(athletes, moves.rows, youth, { outside });
  const indivByKey = new Map<string, PlanRow>();
  // A week taken back, or a draft nobody was sent, is not theirs to miss (as computeRoster).
  // A trainee's race is a row beside the week their coach planned; for a club runner such a row is the week itself.
  for (const p of coachWeeksFirst(await givenPlans(db, indivRows))) {
    const key = `${p.athlete_id}|${p.week_start_date}`;
    if (!indivByKey.has(key)) indivByKey.set(key, p);
  }

  const planIds = [...new Set([...indivByKey.values(), ...sharedByWeek.values()].map((p) => p.id))];
  const attribution = new Map<string, Map<string, string[]>>();
  if (planIds.length) {
    const res = await fetchAllRows<MatchRow>((a, b) => db
      .from('activity_plan_matches')
      .select('athlete_id, weekly_plan_id, workout_key, activity_id')
      .in('athlete_id', ids)
      .in('weekly_plan_id', planIds)
      .order('activity_id')
      .range(a, b)).catch((e): MatchRow[] => { if (!isMissingMatchesTable(e)) throw e; return []; });
    for (const m of res) {
      const k = `${m.athlete_id}|${m.weekly_plan_id}`;
      const map = attribution.get(k) || new Map<string, string[]>();
      map.set(m.workout_key, [...(map.get(m.workout_key) || []), m.activity_id]);
      attribution.set(k, map);
    }
  }

  const actsByAthlete = new Map<string, GradedRunner['runs']>();
  const rowsOf = new Map<string, ActivityRow[]>();
  const copies = keptCopies(actRows);
  // Saturday's workout done on Sunday (plan-execution/day-late.ts), with the Sunday after the last week for its grade only.
  const late = await lateRuns(db, lateSince, actRows, copies);
  const lateAfter = new Map<string, ActualActivity[]>();
  for (const [k, byKey] of attribution) attribution.set(k, matchesOfKept(byKey, copies));
  for (const r of actRows) {
    if (copies.has(r.id)) continue;
    if (since) rowsOf.set(r.athlete_id, [...(rowsOf.get(r.athlete_id) || []), r]);
    const date = activityLocalDateStr(r.start_time);
    const after = date > runsTo && late.has(r.id);
    if (date < spanFrom || (date > runsTo && !after)) continue;
    const list = (after ? lateAfter : actsByAthlete).get(r.athlete_id) as GradedRunner['runs'] | undefined || [];
    list.push({
      id: r.id,
      date,
      start: r.start_time,
      distance: Number(r.distance) || 0,
      duration: Number(r.duration) || 0,
      movingDuration: r.moving_duration != null ? Number(r.moving_duration) : null,
      averagePace: r.average_pace != null ? Number(r.average_pace) : null,
      averageHr: r.average_hr != null ? Number(r.average_hr) : null,
      activityType: r.activity_type ?? undefined,
    });
    if (after) lateAfter.set(r.athlete_id, list); else actsByAthlete.set(r.athlete_id, list);
  }

  const clubWeek = runnerWeekReader(packs, moves);
  return athletes.map((a: AthleteRow) => {
    const groupName = a.groups?.name ?? (a.group_id ? groupNames.get(a.group_id) : null) ?? null;
    const rg = groupName ? resolveGroup(groupName) : null;
    const squad = rg && rg.index >= 0 ? rg.index + 1 : null;
    const joined = joinedOn(a);
    const away = availabilityAvailable ? knownAway(a, (iso) => israelToday(new Date(iso))) : null;
    const runs = actsByAthlete.get(a.id) || [];
    const graded = weeks.map((week) => {
      const own = indivByKey.get(`${a.id}|${week}`);
      // The club's week only where it is theirs; with none, no workouts.
      const plan = own ?? (noClub(a.id, week) ? undefined : sharedByWeek.get(week));
      const { workouts, noGrade, noKmShare } = own ? { workouts: extractWorkouts(own.parsed_workouts, packs.versionOf(moves.groupOn(a, week))), noGrade: false, noKmShare: false } : clubWeek(plan?.parsed_workouts, a, week);
      const end = addDaysToDateStr(week, 6);
      const matched = plan ? attribution.get(`${a.id}|${plan.id}`) : undefined;
      // A workout recorded in pieces is one run here (plan-execution/pieces.ts).
      const inWeek = joinWeek(late.size ? runsOfWeek([...runs, ...(lateAfter.get(a.id) || [])], week, late) : runs.filter((x) => x.date >= week && x.date <= end), { since, rows: rowsOf.get(a.id) || [], workouts, attribution: matched }).acts;
      const second = secondWorkouts(workouts, week, { own: !!own, runs: inWeek, stored: matched });
      const { planned: all } = plannedForWeek(workouts, week, { second });
      const planned = plannedSince(joined, end, all, runs);
      const adh = assessWeek(planned, inWeek, tolerancesFor(a.id), second?.placed ?? matched);
      const others = otherRows(second, matched, adh, inWeek, tolerancesFor(a.id)).map((x) => x.row);
      return {
        week,
        planned: [...planned.filter((p) => !p.runUnknown), ...others.filter((w) => !w.notJudged).map((w) => w.planned)],
        adh, noGrade, noKmShare,
        ...(others.length ? { others, apart: second!.days } : {}),
        ...(opts.paces ? { onePace: new Set(workouts.flatMap((w) => (w.workoutKey && oneWorkPace(w.steps) ? [w.workoutKey] : []))) } : {}),
      };
    });
    return {
      id: a.id,
      name: a.name || '',
      avatarUrl: a.avatar_url || null,
      squad,
      pack: groupName ? memberPackName(groupName) : null,
      groupId: a.group_id ?? null,
      ...(a.is_academy ? { academy: true } : {}),
      availability: availabilityAvailable ? normalizeAvailability(a.availability) : 'active',
      break: a.break ?? null,
      ...(a.availability_since ? { availabilitySince: israelToday(new Date(a.availability_since)) } : {}),
      ...(away ? { away } : {}),
      joined,
      weeks: graded,
      runs,
    };
  });
}
