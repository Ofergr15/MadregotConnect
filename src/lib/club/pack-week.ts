/**
 * One pack's plan week, pack-level numbers only (feed v5 pack section, gaps 4-6 of the
 * 21.12 night review): sessions planned/done, km planned/done, how many members ran
 * this week and today, and a 6-week km trend.
 *
 * No second definition of "planned" or "done" lives here:
 *  - sessions: `tallyAthleteWeek` is the per-athlete step `loadClubSummary` runs for
 *    `adherence.byPack` (lib/club/summary.ts now calls it too): the shared plan's
 *    sessions for the athlete's lane (plannedForWeek), minus those before they joined
 *    and those from today on, graded by `assessWeek` (plannedCount / completedCount).
 *  - km planned: `plannedMidpointMetres` (the trainee km chart's plannedM, the rule
 *    api/academy/me draws done against planned with): the mid-point of each session's
 *    distance range over the week's prescribed sessions (optional and before-join out).
 *  - two workouts on a day of the club's week (academy/same-day.ts): from SECOND_WORKOUT_CLUB_FROM on both are in the sessions
 *    and in the planned km. One nobody can say was done is in neither, as in the coach's table.
 *  - km done: the athlete's runs in the plan week (isRunType, the list assessWeek grades
 *    with: a ride's km are not the week's).
 *
 * Plan week (Sunday) for everything, CLAUDE.md "two anchors": this is a plan-vs-done
 * number, so the window is the plan's. It is NOT the activity-week km of the leaderboard.
 *
 * Exposure (CLAUDE.md): pack-level totals only, never a per-athlete value or a name, and
 * every number is null for a pack with fewer than PACK_MIN_MEMBERS members.
 */
import { countedMembers } from '@/lib/packs/counted';
import type { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { COACH_ID } from '@/lib/constants';
import { dayLateSince, lateRuns, runsOfWeek, type LateRuns } from '@/lib/plan-execution/day-late';
import { assessWeek, plannedMidpointMetres, type ActualActivity } from '@/lib/academy/adherence';
import { otherRows, secondWorkouts, weekOfAll } from '@/lib/academy/same-day';
import { tellsClubWorkoutsApart } from '@/lib/plans/day-sessions';
import { plannedEndsMetres } from '@/lib/academy/planned-ends';
import { isRunType } from '@/lib/academy/load';
import { resolveClubScope } from '@/lib/features/flags';
import { enablementRows } from '@/lib/features/server';
import { extractWorkouts, plannedForWeek } from '@/lib/academy/report';
import { runnerWeekReader, type PackWeek } from '@/lib/academy/pack-week';
import { loadPackMoves } from '@/lib/groups/pack-moves';
import { loadShownPacks } from '@/lib/academy/book-server';
import { keptCopies, matchesOfKept } from '@/lib/academy/twins';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { publishedByWeek, type ClubWeekRow } from '@/lib/plans/published-week';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { activityLocalDateStr, addDaysToDateStr, israelToday, listOfIndex, planWeekStartOf, resolveGroup, shiftWeekStart } from '@/lib/utils';

type Db = ReturnType<typeof createServerClient>;

/** The flag gating GET /api/packs/:id/week-aggregate (default off). */
export const PACK_WEEK_FEATURE = 'native_pack_week_aggregate' as const;

/** Below this many members a pack's numbers are hidden (null) for everyone. */
export const PACK_MIN_MEMBERS = 4;
/** Plan weeks in the trend, the requested week last. */
export const PACK_TREND_WEEKS = 6;

/** The plan lane a pack reads (Group N → N, the fourth pack → 3); an unrecognised pack reads lane 2, as in the club summary. */
export function laneForPackIndex(index: number | null | undefined): number {
  return listOfIndex(index ?? -1) ?? 2;
}

/** One runner's workouts of one week and the runs matched to them. */
type TiesOf = (athleteId: string, week: string) => Map<string, string[]> | undefined;
export type WorkoutTies = TiesOf & {
  /** Every match of the weeks that tell two workouts of a day apart, whatever the switch says: only a match says whose a run is. */
  stored?: TiesOf;
  /** These weeks tell them apart, and their matches could not be read. */
  unread?: ReadonlySet<string>;
};

/** What tallyAthleteWeek takes of them for one runner and week. */
export const tiesFor = (of: WorkoutTies | undefined, athleteId: string, week: string) => ({
  ties: of?.(athleteId, week), stored: of?.stored?.(athleteId, week), unread: !!of?.unread?.has(week),
});

/** Runners in one read of the matches: their ids are in its address. */
const RUNNERS_PER_READ = 100;

/**
 * Which run was which workout, for a workout done on another day of its week: without it that day has no run and counts as
 * missed here only. Switch `athlete_moved_workout_in_packs`; off, or not read, the run of the day decides, as before.
 * `late`: Saturday's workouts done on Sunday (plan-execution/day-late.ts), which count also with that switch off.
 * From SECOND_WORKOUT_CLUB_FROM on the matches are read either way (`stored`), and a failed read is said (`unread`).
 * `copies`: the recordings the caller dropped (academy/twins.ts); a match on one of them is the kept one's.
 */
export async function readWorkoutTies(db: Db, plans: Array<{ id: string; week_start_date: string }>, athleteIds: string[], copies: Map<string, string> = new Map(), late: LateRuns = new Map()): Promise<WorkoutTies> {
  const none: WorkoutTies = () => undefined;
  if (!plans.length || !athleteIds.length) return none;
  const apart = new Set(plans.map((p) => p.week_start_date).filter((w) => tellsClubWorkoutsApart(addDaysToDateStr(w, 6))));
  try {
    const flag = 'athlete_moved_workout_in_packs';
    const moved = resolveClubScope(flag, (await enablementRows(flag, db)) ?? []);
    if (!moved && !late.size && !apart.size) return none;
    const weekOf = new Map(plans.filter((p) => moved || late.size || apart.has(p.week_start_date)).map((p) => [p.id, p.week_start_date]));
    const groups = Array.from({ length: Math.ceil(athleteIds.length / RUNNERS_PER_READ) }, (_, i) => athleteIds.slice(i * RUNNERS_PER_READ, (i + 1) * RUNNERS_PER_READ));
    const rows = (await Promise.all(groups.map((ids) => fetchAllRows<{ athlete_id: string; weekly_plan_id: string; workout_key: string; activity_id: string }>((a, b) => db
      .from('activity_plan_matches').select('athlete_id, weekly_plan_id, workout_key, activity_id')
      .in('athlete_id', ids).in('weekly_plan_id', [...weekOf.keys()]).order('activity_id').range(a, b))))).flat();
    const read = (these: typeof rows): TiesOf => {
      const ties = new Map<string, Map<string, string[]>>();
      for (const r of these) {
        const k = `${r.athlete_id}|${weekOf.get(r.weekly_plan_id)}`;
        const of = ties.get(k) ?? new Map<string, string[]>();
        of.set(r.workout_key, [...(of.get(r.workout_key) ?? []), r.activity_id]);
        ties.set(k, of);
      }
      for (const [k, byKey] of ties) ties.set(k, matchesOfKept(byKey, copies));
      return (athleteId, week) => ties.get(`${athleteId}|${week}`);
    };
    const ties = read(moved ? rows : rows.filter((r) => late.get(copies.get(r.activity_id) ?? r.activity_id) === weekOf.get(r.weekly_plan_id)));
    return apart.size ? Object.assign(ties, { stored: read(rows.filter((r) => apart.has(weekOf.get(r.weekly_plan_id)!))) }) : ties;
  } catch (err) {
    noteSwallowed('club.pack-week.ties', err);
    return apart.size ? Object.assign(none, { unread: apart }) : none;
  }
}

/** The packs' late runs. Not read: as if there were none, as with the ties. */
export async function lateOf(db: Db, rows: Array<{ id: string; start_time: string }>, copies?: Map<string, string>): Promise<LateRuns> {
  try {
    return await lateRuns(db, await dayLateSince(db), rows, copies);
  } catch (err) {
    noteSwallowed('club.pack-week.late', err);
    return new Map();
  }
}

export interface AthleteWeekTally {
  /** Prescribed sessions due before today (and after joining), as adherence.byPack counts them. */
  plannedCount: number;
  completedCount: number;
  /** A day of this week has two workouts and whose the runs are was not read: the two counts above are 0 and say nothing. */
  unread?: true;
  /** Planned metres over the whole plan week (prescribed, after joining). */
  plannedM: number;
  /** Its low and high ends (planned-ends.ts). */
  plannedMinM: number;
  plannedMaxM: number;
  /** Run metres in the plan week. */
  doneM: number;
  /** At least one run (distance > 0) in the plan week. */
  ran: boolean;
}

/**
 * One athlete, one plan week. `acts` may hold any dates; only the week's are read.
 * `today` = Israel calendar day (sessions on or after it are not due yet).
 */
export function tallyAthleteWeek(o: {
  workouts: ParsedWorkout[];
  week: string;
  today: string;
  joined: string | null;
  acts: ActualActivity[];
  ties?: Map<string, string[]>;
  /** Saturday's workouts done on Sunday (plan-execution/day-late.ts); `ties` has them. */
  late?: LateRuns;
  /** All this runner's matches of the week: read only when a day of it has two workouts told apart. */
  stored?: Map<string, string[]>;
  /** Those were asked for and could not be read. */
  unread?: boolean;
}): AthleteWeekTally {
  const end = addDaysToDateStr(o.week, 6);
  const inWeek = o.acts.filter((x) => x.date >= o.week && x.date <= end);
  const graded = o.late?.size ? runsOfWeek(o.acts, o.week, o.late) : inWeek;
  // Not read: the plan is still known, so its km are all of them, and no run is put on any workout.
  const known = o.unread ? { runs: [], stored: undefined } : { runs: graded, stored: o.stored ?? o.ties };
  const second = secondWorkouts(o.workouts, o.week, { own: false, ...known });
  const theirs = plannedForWeek(o.workouts, o.week, { second }).planned.filter((p) => !o.joined || p.date >= o.joined);
  // Sessions before they joined aren't theirs to miss; today's and later aren't missed yet.
  const due = theirs.filter((p) => p.date < o.today);
  const unread = !!second && !!o.unread && due.length > 0;
  const adh = due.length && !unread ? assessWeek(due, graded, undefined, second?.placed ?? o.ties) : null;
  const all = second && adh ? weekOfAll([...adh.workouts, ...otherRows(second, known.stored, adh, graded).map((x) => x.row)]) : adh;
  // The km are the whole week's, so its other workouts are asked over all of it.
  const others = second ? otherRows(second, known.stored, assessWeek(theirs, known.runs, undefined, second.placed), known.runs).filter((x) => !x.row.notJudged).map((x) => x.row.planned) : [];
  const asked = [...theirs, ...others].filter((p) => !p.optional && !p.runUnknown);
  const runs = inWeek.filter((a) => isRunType(a.activityType) && a.distance > 0);
  const ends = plannedEndsMetres(asked);
  return {
    plannedCount: all?.plannedCount ?? 0,
    completedCount: all?.completedCount ?? 0,
    ...(unread ? { unread: true as const } : {}),
    plannedM: plannedMidpointMetres(asked),
    plannedMinM: ends.min,
    plannedMaxM: ends.max,
    doneM: Math.round(runs.reduce((s, a) => s + a.distance, 0)),
    ran: runs.length > 0,
  };
}

export interface PackWeekTrendPoint { weekStart: string; kmDone: number; kmPlanned: number; kmPlannedMin: number; kmPlannedMax: number; donePct: number | null }

export interface PackWeekAggregate {
  packId: string;
  /** Plan week (Sunday). */
  week: string;
  members: number;
  /** True when members < PACK_MIN_MEMBERS: every number below is null. */
  hidden: boolean;
  /** Also null, with the next one and its %, when a day has two workouts and whose the runs are was not read. */
  sessionsPlanned: number | null;
  sessionsDone: number | null;
  kmPlanned: number | null;
  /** The low and high ends of `kmPlanned`: apart only when a session was written as a range. */
  kmPlannedMin: number | null;
  kmPlannedMax: number | null;
  kmDone: number | null;
  /** done km / planned km (whole plan week), %; null when nothing is planned, or when this pack's paces are not known. */
  kmDonePct: number | null;
  /** done / planned sessions due so far, %; the adherence.byPack number for this pack. */
  sessionsDonePct: number | null;
  /** Distinct members with >= 1 run in the plan week. */
  ranThisWeek: number | null;
  /** Distinct members with >= 1 run today (Israel day). Null for a week that is not the current one. */
  ranToday: number | null;
  /** PACK_TREND_WEEKS plan weeks, oldest first, `week` last. */
  trend: PackWeekTrendPoint[] | null;
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((100 * n) / d) : null);
const km1 = (m: number) => Math.round(m / 100) / 10;

export interface PackMemberRow { id: string; created_at: string | null }

/**
 * Pure: fold the members' tallies into the pack payload. `members.length < 4` → all null.
 */
export function buildPackWeekAggregate(o: {
  packId: string;
  lane: number;
  /** The club's week as this member's watch had it, by their pack of that day; without it, `lane`'s version as stored. */
  weekOf?: (club: unknown, memberId: string, week: string) => PackWeek;
  weeks: string[];
  today: string;
  members: PackMemberRow[];
  planByWeek: Map<string, { parsed_workouts: unknown }>;
  actsBy: Map<string, ActualActivity[]>;
  tiesOf?: WorkoutTies;
  late?: LateRuns;
}): PackWeekAggregate {
  const week = o.weeks[o.weeks.length - 1];
  const base = { packId: o.packId, week, members: o.members.length };
  if (o.members.length < PACK_MIN_MEMBERS) {
    return {
      ...base, hidden: true, sessionsPlanned: null, sessionsDone: null, kmPlanned: null, kmPlannedMin: null, kmPlannedMax: null, kmDone: null,
      kmDonePct: null, sessionsDonePct: null, ranThisWeek: null, ranToday: null, trend: null,
    };
  }
  const perWeek = o.weeks.map((w) => {
    const plan = o.planByWeek.get(w);
    const stored = plan && !o.weekOf ? extractWorkouts(plan.parsed_workouts, o.lane) : [];
    const t = { noKmShare: false, unread: false, planned: 0, done: 0, plannedM: 0, minM: 0, maxM: 0, doneM: 0, ran: 0 };
    for (const m of o.members) {
      const { workouts, noKmShare } = (plan && o.weekOf?.(plan.parsed_workouts, m.id, w)) || { workouts: stored, noKmShare: false };
      t.noKmShare ||= noKmShare;
      const a = tallyAthleteWeek({
        workouts, week: w, today: o.today, joined: m.created_at ? String(m.created_at).slice(0, 10) : null,
        acts: o.actsBy.get(m.id) || [], ...tiesFor(o.tiesOf, m.id, w), late: o.late,
      });
      t.unread ||= !!a.unread;
      t.planned += a.plannedCount; t.done += a.completedCount;
      t.plannedM += a.plannedM; t.doneM += a.doneM;
      t.minM += a.plannedMinM; t.maxM += a.plannedMaxM;
      if (a.ran) t.ran += 1;
    }
    return t;
  });
  const cur = perWeek[perWeek.length - 1];
  const isCurrent = planWeekStartOf(o.today) === week;
  const ranToday = isCurrent
    ? o.members.filter((m) => (o.actsBy.get(m.id) || []).some((a) => a.date === o.today && isRunType(a.activityType) && a.distance > 0)).length
    : null;
  return {
    ...base,
    hidden: false,
    // One member's sessions not known is the pack's not known, never "not done".
    sessionsPlanned: cur.unread ? null : cur.planned,
    sessionsDone: cur.unread ? null : cur.done,
    kmPlanned: km1(cur.plannedM),
    kmPlannedMin: km1(cur.minM),
    kmPlannedMax: km1(cur.maxM),
    kmDone: km1(cur.doneM),
    kmDonePct: cur.noKmShare ? null : pct(cur.doneM, cur.plannedM),
    sessionsDonePct: cur.unread ? null : pct(cur.done, cur.planned),
    ranThisWeek: cur.ran,
    ranToday,
    trend: o.weeks.map((w, i) => ({
      weekStart: w, kmDone: km1(perWeek[i].doneM), kmPlanned: km1(perWeek[i].plannedM), kmPlannedMin: km1(perWeek[i].minM), kmPlannedMax: km1(perWeek[i].maxM), donePct: perWeek[i].noKmShare ? null : pct(perWeek[i].doneM, perWeek[i].plannedM),
    })),
  };
}

interface ActRow {
  id: string; athlete_id: string; start_time: string; distance: number | null; duration: number | null;
  moving_duration: number | null; average_pace: number | null; average_hr: number | null; activity_type: string | null; source: string | null;
}

/** The pack's roster, the same one the club summary counts (active club athletes, not unapproved). */
export async function readPackMembers(db: Db, packId: string): Promise<PackMemberRow[]> {
  const res = await db.from('athletes').select('id, group_id, created_at, approved')
    .eq('coach_id', COACH_ID).eq('status', 'active').eq('group_id', packId);
  if (res.error) throw res.error;
  const counted = await countedMembers(db).then((c) => c && new Set(c.map((m) => m.id)));
  return ((res.data || []) as Array<PackMemberRow & { approved: boolean | null }>)
    .filter((a) => a.approved !== false && (!counted || counted.has(a.id)))
    .map((a) => ({ id: a.id, created_at: a.created_at }));
}

/**
 * Reads + builds. `week` = any date in the wanted plan week (default: this one).
 * Returns null when the pack does not exist. The weeks are the published ones; `drafts`: a staff reader's, the latest row
 * of each week. A plan that could not be read leaves its week without one, and is logged.
 */
export async function loadPackWeekAggregate(
  db: Db, packId: string, opts: { week?: string | null; now?: Date; members?: PackMemberRow[]; drafts?: boolean } = {},
): Promise<PackWeekAggregate | null> {
  const now = opts.now ?? new Date();
  const today = israelToday(now);
  const week = planWeekStartOf(opts.week || today);
  const weeks = Array.from({ length: PACK_TREND_WEEKS }, (_, i) => shiftWeekStart(week, i - (PACK_TREND_WEEKS - 1)));

  const [groupRes, members, plansRes, packs] = await Promise.all([
    db.from('groups').select('id, name').eq('id', packId).maybeSingle(),
    opts.members ? Promise.resolve(opts.members) : readPackMembers(db, packId),
    // The club summary's plan read: the shared plan, newest row per week.
    db.from('weekly_plans').select('id, week_start_date, athlete_id, status, parsed_workouts, created_at')
      .eq('coach_id', COACH_ID).in('week_start_date', weeks).is('athlete_id', null)
      .order('created_at', { ascending: false }),
    loadShownPacks(db),
  ]);
  if (groupRes.error) throw groupRes.error;
  const group = groupRes.data as { id: string; name: string | null } | null;
  if (!group) return null;
  const lane = laneForPackIndex(resolveGroup(group.name ?? undefined).index);
  if (plansRes.error) noteSwallowed('club.pack-week.plans', plansRes.error);
  const planRows = (plansRes.data || []) as ClubWeekRow[];
  const planByWeek = opts.drafts ? new Map<string, { parsed_workouts: unknown }>() : await publishedByWeek(db, planRows, 'club.pack-week.plan');
  if (opts.drafts) for (const p of planRows) if (!planByWeek.has(p.week_start_date)) planByWeek.set(p.week_start_date, p);

  const actsBy = new Map<string, ActualActivity[]>();
  let copies = new Map<string, string>();
  let late: LateRuns = new Map();
  if (members.length >= PACK_MIN_MEMBERS) {
    const ids = members.map((m) => m.id);
    const rows = await fetchAllRows<ActRow>((a, b) => db.from('athlete_activities')
      .select('id, athlete_id, start_time, distance, duration, moving_duration, average_pace, average_hr, activity_type, source')
      .in('athlete_id', ids).gte('start_time', `${addDaysToDateStr(weeks[0], -1)}T00:00:00Z`)
      .lte('start_time', `${addDaysToDateStr(week, 7)}T23:59:59Z`)
      .order('id').range(a, b));
    // A Garmin + Strava copy of one run is one run (same rule as the trainee km chart).
    copies = keptCopies(rows);
    late = await lateOf(db, rows, copies);
    for (const r of rows) {
      if (copies.has(r.id)) continue;
      const list = actsBy.get(r.athlete_id) || [];
      list.push({
        id: r.id, date: activityLocalDateStr(r.start_time), distance: Number(r.distance) || 0,
        duration: Number(r.duration) || 0, movingDuration: r.moving_duration != null ? Number(r.moving_duration) : null,
        averagePace: r.average_pace != null ? Number(r.average_pace) : null,
        averageHr: r.average_hr != null ? Number(r.average_hr) : null, activityType: r.activity_type ?? undefined,
      });
      actsBy.set(r.athlete_id, list);
    }
  }

  // Who is counted is who is in the pack today; what each of them had to run is their pack's of that day.
  const read = runnerWeekReader(packs, await loadPackMoves(db, members.length >= PACK_MIN_MEMBERS ? members.map((m) => m.id) : []));
  const tiesOf = await readWorkoutTies(db, planRows, members.length >= PACK_MIN_MEMBERS ? members.map((m) => m.id) : [], copies, late);
  return buildPackWeekAggregate({ packId, lane, tiesOf, late, weekOf: (club, id, w) => read(club, { id, group_id: packId }, w), weeks, today, members, planByWeek, actsBy });
}
