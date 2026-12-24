/**
 * Every runner's plan weeks, graded — the read the staff grids share (TP-VS-MADREGOT §2).
 *
 * The same reads and the same grading as `computeRoster` (roster-server.ts), for any
 * span of plan weeks and only the runners a staff caller may see:
 *
 *  - plans: the runner's own week, else the club's shared week (`extractWorkouts` on the
 *    runner's pack lane, `plannedForWeek`); sessions before the runner joined are dropped;
 *  - runs: `athlete_activities` in the span, paged (`fetchAllRows`), twins removed;
 *  - grading: `assessWeek` with the club's tolerances (or the member's pace band) and the
 *    matcher's attribution (`activity_plan_matches`).
 *
 * Nothing here decides a colour or a flag; the callers do (pure, tested).
 */

import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { activityLocalDateStr, addDaysToDateStr, memberPackName, resolveGroup } from '@/lib/utils';
import { assessWeek, type ActualActivity, type PlannedWorkout, type WeekAdherence } from '@/lib/academy/adherence';
import { extractWorkouts, plannedForWeek } from '@/lib/academy/report';
import { paceBandTolerancesFor } from '@/lib/pace-band/server';
import { loadAcademySettings } from '@/lib/academy/settings-server';
import { withoutTwins } from '@/lib/academy/twins';
import { isMissingMatchesTable } from '@/lib/plans/match-athlete-activities';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { inScope } from '@/lib/academy/staff-scope';
import { coachWeeksFirst } from '@/lib/plans/scope-server';
import { normalizeAvailability, type Availability } from './attention';
import { isRosterMember, readAthletes, type AthleteRow } from './roster-server';

type Db = ReturnType<typeof createServerClient>;

export interface GradedWeek {
  week: string;
  planned: PlannedWorkout[];
  adh: WeekAdherence;
}

export interface GradedRunner {
  id: string;
  name: string;
  avatarUrl: string | null;
  /** 1..3, or null for no club pack. */
  squad: number | null;
  pack: string | null;
  groupId: string | null;
  availability: Availability;
  joined: string | null;
  weeks: GradedWeek[];
  /** Every run in the span (twins removed), by the runner's local date. */
  runs: ActualActivity[];
}

interface PlanRow { id: string; athlete_id?: string | null; week_start_date: string; parsed_workouts: unknown; created_at: string }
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

  const [{ rows: athleteRows, availability: availabilityAvailable }, groupsRes, sharedRes, settings] = await Promise.all([
    readAthletes(db),
    db.from('groups').select('id, name'),
    withStatuses(db
      .from('weekly_plans')
      .select('id, week_start_date, parsed_workouts, created_at')
      .eq('coach_id', COACH_ID)
      .in('week_start_date', weeks)
      .is('athlete_id', null), opts.statuses)
      .order('created_at', { ascending: false }),
    loadAcademySettings(),
  ]);
  const athletes = inScope(athleteRows.filter(isRosterMember), scope, (a) => a.id)
    .filter((a) => !opts.groupId || a.group_id === opts.groupId);
  const ids = athletes.map((a) => a.id);
  if (!ids.length) return [];

  const groupNames = new Map<string, string>(((groupsRes.data || []) as Array<{ id: string; name: string }>).map((g) => [g.id, g.name]));
  const sharedByWeek = new Map<string, PlanRow>();
  for (const p of (sharedRes.data || []) as PlanRow[]) if (!sharedByWeek.has(p.week_start_date)) sharedByWeek.set(p.week_start_date, p);

  // start_time holds the athlete's local wall clock as UTC (activityLocalDateStr): read as written.
  const [tolerancesFor, indivRows, actRows] = await Promise.all([
    paceBandTolerancesFor(db, settings.tolerances, ids),
    fetchAllRows<PlanRow>((a, b) => withStatuses(db
      .from('weekly_plans')
      .select('id, athlete_id, week_start_date, parsed_workouts, created_at')
      .in('athlete_id', ids)
      .in('week_start_date', weeks), opts.statuses)
      .order('created_at', { ascending: false })
      .order('id')
      .range(a, b)).catch(() => [] as PlanRow[]),
    runsTo < spanFrom ? Promise.resolve([] as ActivityRow[]) : fetchAllRows<ActivityRow>((a, b) => db
      .from('athlete_activities')
      .select('id, athlete_id, start_time, distance, duration, moving_duration, average_pace, average_hr, activity_type')
      .in('athlete_id', ids)
      .gte('start_time', `${spanFrom}T00:00:00Z`)
      .lte('start_time', `${runsTo}T23:59:59Z`)
      .order('id')
      .range(a, b)),
  ]);

  const indivByKey = new Map<string, PlanRow>();
  // A trainee's race is a row beside the week their coach planned; for a club runner such a row is the week itself.
  for (const p of coachWeeksFirst(indivRows)) {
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

  const actsByAthlete = new Map<string, ActualActivity[]>();
  for (const r of withoutTwins(actRows)) {
    const date = activityLocalDateStr(r.start_time);
    if (date < spanFrom || date > runsTo) continue;
    const list = actsByAthlete.get(r.athlete_id) || [];
    list.push({
      id: r.id,
      date,
      distance: Number(r.distance) || 0,
      duration: Number(r.duration) || 0,
      movingDuration: r.moving_duration != null ? Number(r.moving_duration) : null,
      averagePace: r.average_pace != null ? Number(r.average_pace) : null,
      averageHr: r.average_hr != null ? Number(r.average_hr) : null,
      activityType: r.activity_type ?? undefined,
    });
    actsByAthlete.set(r.athlete_id, list);
  }

  return athletes.map((a: AthleteRow) => {
    const groupName = a.groups?.name ?? (a.group_id ? groupNames.get(a.group_id) : null) ?? null;
    const rg = groupName ? resolveGroup(groupName) : null;
    const squad = rg && rg.index >= 0 ? rg.index + 1 : null;
    const lane = squad ?? 2;
    const joined = a.created_at ? String(a.created_at).slice(0, 10) : null;
    const runs = actsByAthlete.get(a.id) || [];
    const graded = weeks.map((week) => {
      const plan = indivByKey.get(`${a.id}|${week}`) ?? sharedByWeek.get(week);
      const { planned: all } = plannedForWeek(extractWorkouts(plan?.parsed_workouts, lane), week);
      const planned = all.filter((p) => !joined || p.date >= joined);
      const end = addDaysToDateStr(week, 6);
      const adh = assessWeek(planned, runs.filter((x) => x.date >= week && x.date <= end), tolerancesFor(a.id),
        plan ? attribution.get(`${a.id}|${plan.id}`) : undefined);
      return { week, planned, adh };
    });
    return {
      id: a.id,
      name: a.name || '',
      avatarUrl: a.avatar_url || null,
      squad,
      pack: groupName ? memberPackName(groupName) : null,
      groupId: a.group_id ?? null,
      availability: availabilityAvailable ? normalizeAvailability(a.availability) : 'active',
      joined,
      weeks: graded,
      runs,
    };
  });
}
