import type { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { keptCopies } from '@/lib/academy/twins';
import { isOnlineTrainee } from '@/lib/academy/online';
import { isOnlineByRule, trackFromFormOn } from '@/lib/academy/track-rule';
import { RUNS_ONLY_OR } from '@/lib/activities/sport';
import { COACH_ID } from '@/lib/constants';
import { feedbackKeysOf } from '@/lib/feedback/keys';
import { withAppleSource } from '@/lib/data-sources/no-source';
import { normalizeStoredLaps } from '@/lib/garmin/laps';
import { packOn, readPackHistory, type PackHistoryRow } from '@/lib/groups/pack-history';
import { isFixtureEmail } from '@/lib/notifications/feedback-recipients';
import { isClubAccount } from '@/lib/notifications/prefs';
import { buildSession, packPlacer, type ActivityRow, type AttendanceRow, type GroupRow } from '@/lib/pack-stories/build';
import type { Pack } from '@/lib/pack-stories/model';
import { givenPlans } from '@/lib/plans/given-plan';
import { isMarkedWorkout } from '@/lib/plans/marked-workout';
import { workoutPlanForGroup } from '@/lib/plans/match-athlete-activities';
import { publishedClubWeek } from '@/lib/plans/published-week';
import { planDayKey } from '@/lib/plans/workout-parsing';
import { israelWallToUtc } from '@/lib/stories/instances';
import { outOn } from '@/lib/athletes/away-server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { addDaysToDateStr, getPlanWeekStart, israelToday } from '@/lib/utils';
import { stands, type SentRow } from '@/lib/watch/moved-sessions';
import { youthAthleteIds } from '@/lib/youth/world';
import { detectReps, repPace } from './model';

/**
 * THE summary of a day with a marked workout (`isMarkedWorkout`, lib/plans/marked-workout.ts), per club pack and per
 * academy level: items 159 and 161. One engine for the staff's page (GET /api/quality-summary) and the 08:00 push
 * (./morning-summary.ts).
 *
 * Who is planned: whoever's OWN week that was given to them marks the day (an academy trainee, in their level), else the
 * club's published week for their pack of that day. A session a coach moved for one runner is on the day it was moved to, as
 * for the question after it (lib/feedback/quality-hour.ts). Under-21 have no club week: only their own puts them in a group, and
 * nothing says so. Whoever is injured or on a break that day and did not run the workout is not planned. Online trainees (isOnlineTrainee), whoever is not approved and whoever has no group are not in it.
 *
 * Groups only: no name and no id leaves this file, and a number that rests on fewer than `MIN_PEOPLE` people is a reason
 * instead. A total is the sum of what is shown, so nothing withheld can be found by subtracting. 
 * The answers, the distance and the pace are not live, or two looks with one runner between them would give that runner's:
 * each group's are counted once, from 08:00 the next morning, and that count is kept (`app_settings`, the numbers only) and
 * stays whatever one person then does. It is counted again only when at least `MIN_PEOPLE` more are in it. Before that: 'not_yet'.
 *
 * `ran` = has a run that is matched to the marked workout. `ran` + `noData` + `missed` = `planned`; another run that day is
 * no `ran`: with a watch that synced since, the workout is `missed`. No data = not known, never "missed": nothing connected,
 * nothing synced since the group finished, a run that day that is matched to no workout at all (the matcher may have failed), or a
 * run on the day a coach moved the session to (the matcher goes by the plan's day and can pass over it). What the plan or the runs do not say is null, never 0. Any read that fails throws.
 */
type Db = ReturnType<typeof createServerClient>;
export const MIN_PEOPLE = 4;
/** When a day's answers are counted: the next morning, with the push (QUALITY_SUMMARY_HOUR). */
const ANSWERS_AT = '08:00';
const PACKS: Pack[] = [1, 2, 3];
/** The fourth pack runs pack 3's list. */
const listOf = (p: Pack) => Math.min(p, 3) as 1 | 2 | 3;
/** Days worked on side by side, and ids in one address. */
const DAYS_AT_ONCE = 3;
const IDS = 100;
const ORDER = ['pack', 'level'];

export interface Counts { planned: number; ran: number; noData: number; missed: number }
/** How many said how hard it was, their average (1-10, to half a point), and how many of the group reported pain that day. */
export type Answers = { answered: number; effort: number; pain: number } | { withheld: 'few_answers' | 'not_yet' };
export interface PlanActual { planned: number; actual: number }
/** Averages over the people whose run and plan both say it. km, and seconds per km of the fast part. null = nobody's does. */
export type Against = PlanActual | null | { withheld: 'few_runs' | 'not_yet' };
export interface VsPlan { distance: Against; fastPace: Against }
export type GroupSummary = { key: string; name: string; kind: 'pack' | 'academy' } & ({ withheld: 'few_people' } | (Counts & { workout: string | null; answers: Answers; vsPlan: VsPlan }));
export interface DaySummary {
  date: string;
  /** 'no_runs_yet': today, before the first run of the workout in a group that is shown. */
  state: 'marked' | 'no_runs_yet';
  /** The names of the club's marked workouts that day; [] = only academy weeks mark it. */
  workouts: string[];
  /** The groups that are shown, together; `answers` those whose answers are. null = every group is withheld. */
  total: (Counts & { answers: Answers }) | null;
  groups: GroupSummary[];
}

interface Person {
  id: string; approved: boolean | null; email: string | null; role: string | null; is_academy: boolean | null; academy_track: string | null; academy_band_id: string | null;
  group_id: string | null; created_at: string | null; has_garmin: boolean | null; has_strava: boolean | null; garmin_last_sync_at: string | null; strava_last_sync_at: string | null;
}
interface Club { people: Person[]; youth: Set<string>; groups: GroupRow[]; bands: Array<{ id: string; name: string; band_number: number }>; history: Map<string, PackHistoryRow[]>; apple: Set<string> }
interface Session { name: string | null; km: number | null; fast: number | null; /** Its marked workouts, as a match names them. */ keys: Set<string> }
interface Week {
  club: unknown;
  own: Map<string, unknown>;
  /** The marked sessions that are on another day for one runner: runner → session → that day. */
  moved: Map<string, Map<string, string>>;
}
type Moves = ReadonlyMap<string, string>;

const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
const round = (n: number, step: number) => Math.round(n / step) * step;
const weekOf = (date: string) => getPlanWeekStart(new Date(`${date}T12:00:00`));

/** The planned pace of the fast part, s/km: the work steps, each by its length. null when a step does not say its pace. */
export function plannedFast(steps: WorkoutStep[] | undefined): number | null {
  let km = 0, s = 0, known = true;
  const one = (x: WorkoutStep, times: number) => {
    if (x.repeatSteps?.length) { for (const y of x.repeatSteps) one(y, times * Math.max(1, x.repeatCount || 1)); return; }
    if (x.type !== 'interval' || !x.durationValue || (x.durationType !== 'time' && x.durationType !== 'distance')) return;
    const limits = [x.targetPaceMinPerKm, x.targetPaceMaxPerKm].filter((p): p is number => !!p);
    if (!limits.length) { known = false; return; }
    const pace = mean(limits), long = (x.durationType === 'distance' ? x.durationValue / 1000 : x.durationValue / pace) * times;
    km += long; s += long * pace;
  };
  for (const x of steps ?? []) one(x, 1);
  return known && km > 0 ? s / km : null;
}

/** One plan's marked session on this day, or null. */
function sessionOf(workouts: ParsedWorkout[] | undefined, weekStart: string, date: string, moved?: Moves): Session | null {
  const list = (workouts ?? []).filter((w) => isMarkedWorkout(w) && (moved?.get(w.workoutKey ?? '') ?? planDayKey(weekStart, w.dayOfWeek)) === date);
  if (!list.length) return null;
  const m = list.map((w) => w.expectedDistanceM ?? 0);
  return {
    name: list.map((w) => (w.workoutName || w.name || '').trim()).filter(Boolean).join(' + ') || null,
    km: m.every((x) => x > 0) ? m.reduce((a, b) => a + b, 0) / 1000 : null,
    fast: plannedFast(list.flatMap((w) => w.steps ?? [])),
    keys: new Set(list.flatMap((w) => w.workoutKey ?? [])),
  };
}
const inPack = (week: Week, pack: Pack, date: string, moved?: Moves) => sessionOf(workoutPlanForGroup(week.club, listOf(pack))?.workouts, weekOf(date), date, moved);
const inOwn = (own: unknown, date: string, moved?: Moves) =>
  PACKS.map((p) => sessionOf(workoutPlanForGroup(own, p)?.workouts, weekOf(date), date, moved)).find((x) => x) ?? null; // one list, whatever pack it is stored under

/** A week stored as one list holds each pack's paces side by side: spelled out, as the watch senders do. */
function perPack(stored: unknown): unknown {
  const one = Array.isArray(stored) ? stored : (stored as { workouts?: unknown } | null)?.workouts;
  return Array.isArray(one) ? splitIntoGroups({ workouts: one as ParsedWorkout[] }) : stored;
}

/** The weeks as they were given: the club's published one, and each runner's own. */
async function readWeeks(db: Db, from: string, to: string): Promise<Map<string, Week>> {
  const starts: string[] = [];
  for (let w = weekOf(from); w <= to; w = addDaysToDateStr(w, 7)) starts.push(w);
  type Row = { id: string; athlete_id: string | null; week_start_date: string; status: string | null; parsed_workouts: unknown; created_at: string };
  const [club, rows] = await Promise.all([
    Promise.all(starts.map((w) => publishedClubWeek(db as never, w))),
    fetchAllRows<Row>((a, b) => db.from('weekly_plans').select('id, athlete_id, week_start_date, status, parsed_workouts, created_at')
      .eq('coach_id', COACH_ID).in('week_start_date', starts).order('created_at', { ascending: false }).order('id').range(a, b) as never),
  ]);
  const weeks = new Map(starts.map((w, i): [string, Week] => [w, { club: perPack(club[i]?.parsed ?? null), own: new Map(), moved: new Map() }]));
  const plans: SentPlan[] = rows.flatMap((r) => (r.athlete_id ? [] : [{ id: r.id, start: r.week_start_date.slice(0, 10), who: null }]));
  for (const r of await givenPlans(db as never, rows.filter((x) => x.athlete_id))) { // newest first
    const start = r.week_start_date.slice(0, 10), own = weeks.get(start)?.own;
    if (!own || own.has(r.athlete_id!)) continue;
    own.set(r.athlete_id!, r.parsed_workouts);
    plans.push({ id: r.id, start, who: r.athlete_id });
  }
  await readMoves(db, weeks, plans);
  return weeks;
}

/** A plan sessions were sent by: a runner's own, or the club's (`who` null). */
interface SentPlan { id: string; start: string; who: string | null }

/** Fills `moved`: where a coach's send put a marked session of one runner, by the rule of movedSessions, for everybody in one go. */
async function readMoves(db: Db, weeks: Map<string, Week>, plans: SentPlan[]): Promise<void> {
  const homes = new Map(plans.map((p) => {
    const week = weeks.get(p.start)!, stored = p.who ? week.own.get(p.who) : week.club;
    return [p.id, new Map(PACKS.flatMap((g) => workoutPlanForGroup(stored, g)?.workouts ?? []).filter(isMarkedWorkout)
      .flatMap((w): Array<[string, string]> => (w.workoutKey ? [[w.workoutKey, planDayKey(p.start, w.dayOfWeek)]] : [])))] as const;
  }));
  const byId = new Map(plans.filter((p) => homes.get(p.id)!.size).map((p) => [p.id, p]));
  if (!byId.size) return;
  type Row = SentRow & { athlete_id: string; plan_id: string };
  const keys = [...new Set([...homes.values()].flatMap((h) => [...h.keys()]))];
  const starts = [...byId.values()].map((p) => p.start).sort();
  const read = async (columns: string) => {
    const ids = [...byId.keys()], out: Row[] = [];
    for (let i = 0; i < ids.length; i += IDS) {
      out.push(...await fetchAllRows<Row>((from, to) => db.from('workout_deliveries').select(`id, athlete_id, plan_id, workout_date, workout_key, status, garmin_workout_id, created_at${columns}`)
        .in('plan_id', ids.slice(i, i + IDS)).in('workout_key', keys).gte('workout_date', starts[0]).lte('workout_date', addDaysToDateStr(starts[starts.length - 1], 6)).order('id').range(from, to) as never));
    }
    return out;
  };
  // A database without the Apple columns has nothing sent to an iPhone.
  const rows = await read(', provider, superseded_at').catch((err) => { if (isMissingColumn(err)) return read(''); throw err; });
  const newest = new Map<string, Row>();
  for (const r of rows) {
    const plan = byId.get(r.plan_id)!, week = weeks.get(plan.start)!;
    if (plan.who ? plan.who !== r.athlete_id : week.own.has(r.athlete_id)) continue; // not the week they have
    if (!homes.get(plan.id)!.has(r.workout_key!) || weekOf(r.workout_date.slice(0, 10)) !== plan.start) continue;
    for (const provider of ['garmin', 'apple'] as const) {
      const at = [provider, plan.start, r.athlete_id, r.workout_key].join('|');
      if (stands(r, provider) && r.created_at > (newest.get(at)?.created_at ?? '')) newest.set(at, r);
    }
  }
  // The watch's place first, then the iPhone's, as for the question.
  for (const provider of ['apple', 'garmin']) {
    for (const [at, r] of newest) {
      const { start } = byId.get(r.plan_id)!, day = r.workout_date.slice(0, 10);
      if (!at.startsWith(provider) || day === homes.get(r.plan_id)!.get(r.workout_key!)) continue;
      const { moved } = weeks.get(start)!;
      moved.set(r.athlete_id, (moved.get(r.athlete_id) ?? new Map<string, string>()).set(r.workout_key!, day));
    }
  }
}

/** Whose session was moved to this day. With the club: only who can be in a group. */
const movedTo = (week: Week, date: string, club?: Club) => {
  const ids = [...week.moved].filter(([, m]) => [...m.values()].includes(date)).map(([id]) => id);
  if (!club) return ids;
  const people = new Set(club.people.map((p) => p.id));
  return ids.filter((id) => people.has(id) && (week.own.has(id) || !club.youth.has(id)));
};
/** By a plan, or because at least `MIN_PEOPLE` runners had theirs moved to it: fewer have no group to show anyway. */
const isMarkedDay = (week: Week | undefined, date: string, club?: Club) =>
  !!week && (movedTo(week, date, club).length >= MIN_PEOPLE || PACKS.some((p) => inPack(week, p, date)) || [...week.own.values()].some((own) => inOwn(own, date)));

/** `.in()` over many ids, a hundred in an address. */
async function byIds<T>(ids: string[], read: (some: string[]) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const parts: string[][] = [];
  for (let i = 0; i < ids.length; i += IDS) parts.push(ids.slice(i, i + IDS));
  return (await Promise.all(parts.map(async (some) => {
    const { data, error } = await read(some);
    if (error) throw error;
    return (data ?? []) as T[];
  }))).flat();
}

async function loadClub(db: Db): Promise<Club> {
  const byForm = await trackFromFormOn(db);
  const [all, youth, groups, bands] = await Promise.all([
    fetchAllRows<Person>((from, to) => db.from('athletes')
      .select(`id, approved, email, role, is_academy, academy_track, academy_band_id, group_id, created_at, has_garmin, has_strava, garmin_last_sync_at, strava_last_sync_at${byForm ? ', academy_intake, is_youth, extra_roles' : ''}`)
      .eq('status', 'active').order('id').range(from, to) as never),
    youthAthleteIds(db as never),
    db.from('groups').select('id, name'),
    db.from('academy_bands').select('id, name, band_number').order('sort_order'),
  ]);
  if (youth.failed) throw new Error('who is under 21 was not read');
  for (const r of [groups, bands]) if (r.error) throw r.error;
  const people = all.filter((p) => p.approved !== false && !isClubAccount(p.role) && !isFixtureEmail(p.email) && !(byForm ? isOnlineByRule : isOnlineTrainee)(p));
  const history = new Map<string, PackHistoryRow[]>();
  for (let i = 0; i < people.length; i += IDS) {
    for (const r of await readPackHistory(db as never, people.slice(i, i + IDS).map((p) => p.id), { orThrow: true })) history.set(r.athlete_id, [...(history.get(r.athlete_id) ?? []), r]);
  }
  return {
    people, youth: youth.ids, groups: (groups.data || []) as GroupRow[], bands: (bands.data || []) as Club['bands'], history,
    apple: await withAppleSource(db, people.map((p) => p.id)),
  };
}

/** Of these runs: the ones matched to a workout that is marked for their runner this day (`keysOf`), and the ones matched to any. */
async function matchedRuns(db: Db, runIds: string[], keysOf: (runId: string) => ReadonlySet<string>): Promise<{ marked: string[]; any: Set<string> }> {
  const rows = await byIds<{ activity_id: string; workout_key: string }>(runIds, (some) => db.from('activity_plan_matches').select('activity_id, workout_key').in('activity_id', some));
  return { marked: [...new Set(rows.filter((m) => keysOf(m.activity_id).has(m.workout_key)).map((m) => m.activity_id))], any: new Set(rows.map((m) => m.activity_id)) };
}

type Said = { answered: number; effort: number; pain: number };
/** Over how many runs, and what the plan and the runs say. */
type Measured = PlanActual & { runs: number };
/** Under a group's key its answers; its distance and pace under `<key>/distance` and `<key>/fastPace`. */
type Kept = Said | Measured;
const sizeOf = (k: Kept | undefined) => (!k ? 0 : 'runs' in k ? k.runs : k.answered);
export const answersKey = (date: string) => `quality_summary_answers:${date}`;

/**
 * The numbers a reader may see, per group: the kept count, or a first or a much later one, which is kept before it is
 * shown. Two readers at once: the one that wrote decides for both. Not stored = an error, or the next look would differ.
 */
async function keptAnswers(db: Db, date: string, now: ReadonlyMap<string, Kept | null>): Promise<Map<string, Kept>> {
  const key = answersKey(date);
  for (let turn = 0; turn < 3; turn++) {
    const { data, error } = await db.from('app_settings').select('value').eq('key', key).maybeSingle();
    if (error) throw error;
    const stored = (data as { value: string } | null)?.value;
    const kept = new Map(Object.entries(stored ? JSON.parse(stored) as Record<string, Kept> : {}));
    const later = [...now].filter(([group, said]) => said && sizeOf(said) >= sizeOf(kept.get(group)) + MIN_PEOPLE);
    if (!later.length) return kept;
    for (const [group, said] of later) kept.set(group, said!);
    const row = { value: JSON.stringify(Object.fromEntries(kept)), updated_at: new Date().toISOString() };
    const write = stored === undefined ? await db.from('app_settings').insert({ key, ...row }).select('key')
      : await db.from('app_settings').update(row).eq('key', key).eq('value', stored).select('key');
    if (write.error && write.error.code !== '23505') throw write.error;
    if (!write.error && write.data?.length) return kept;
  }
  throw new Error('the answers were not kept');
}

const add = (into: Map<string, number[]>, id: string, v: number) => into.set(id, [...(into.get(id) ?? []), v]);

async function summarizeDay(db: Db, club: Club, date: string, week: Week, now: Date): Promise<DaySummary> {
  const today = israelToday(now);
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  const next = addDaysToDateStr(date, 1);
  const people = club.people.filter((p) => !p.created_at || p.created_at.slice(0, 10) <= date);
  type Act = Omit<ActivityRow, 'gps_points' | 'laps'> & { garmin_activity_id: number | string; strava_activity_id: number | string | null; source: string | null };
  // Whole: past a thousand rows the rest would be missing without a word, and read as "missed".
  const [acts, attendance, reports] = await Promise.all([
    // start_time is the watch's own wall clock, so a plain range is the local day.
    fetchAllRows<Act>((from, to) => db.from('athlete_activities').select('id, garmin_activity_id, strava_activity_id, athlete_id, start_time, distance, duration, average_pace, average_hr, source').or(RUNS_ONLY_OR)
      .gte('start_time', `${date}T00:00:00`).lt('start_time', `${next}T00:00:00`).order('id').range(from, to) as never),
    // Attendance weeks start on Sunday; the day is an offset into the week. One row per athlete and day.
    fetchAllRows<AttendanceRow>((from, to) => db.from('workout_attendance').select('athlete_id, group_label').eq('week_start_date', addDaysToDateStr(date, -dow)).eq('day_of_week', dow).eq('attending', true)
      .order('athlete_id').range(from, to) as never),
    fetchAllRows<{ athlete_id: string }>((from, to) => db.from('pain_reports').select('athlete_id').is('withdrawn_at', null)
      .gte('created_at', israelWallToUtc(date, '00:00').toISOString()).lt('created_at', israelWallToUtc(next, '00:00').toISOString()).order('id').range(from, to) as never),
  ]);

  // Who is planned, and with whom.
  const thatDay = people.map((p) => ({ id: p.id, name: null, group_id: packOn(club.history.get(p.id) ?? [], p.group_id, date) }));
  const packOf = packPlacer(attendance, thatDay, club.groups);
  const clubs = new Map(PACKS.map((p) => [p, inPack(week, p, date)]));
  const groups = new Map<string, { name: string; kind: 'pack' | 'academy'; ids: string[] }>();
  for (const p of PACKS) if (clubs.get(p)) groups.set(`pack-${p}`, { name: `דבוקה ${p}`, kind: 'pack', ids: [] });
  for (const b of club.bands) groups.set(`level-${b.band_number}`, { name: b.name, kind: 'academy', ids: [] });
  const plans = new Map<string, Session>();
  for (const p of people) {
    const { pack } = packOf(p.id);
    const own = week.own.get(p.id), moved = week.moved.get(p.id);
    const plan = own !== undefined ? inOwn(own, date, moved) : pack && !club.youth.has(p.id) ? (moved ? inPack(week, pack, date, moved) : clubs.get(listOf(pack))) : null;
    if (!plan) continue;
    const band = own !== undefined && p.is_academy ? club.bands.find((b) => b.id === p.academy_band_id) : undefined;
    const key = band ? `level-${band.band_number}` : pack ? `pack-${pack}` : null;
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, { name: `דבוקה ${pack}`, kind: 'pack', ids: [] });
    groups.get(key)!.ids.push(p.id);
    plans.set(p.id, plan);
  }

  const runs = acts.filter((r) => plans.has(r.athlete_id));
  const byRun = new Map(runs.map((r) => [r.id, r]));
  // One run on two accounts counts once, and a stub is no run: as on the session's own screen. But that screen takes the same minute
  // and the same metre for one run, and in a pack that starts together those are often two people: here the second must match too,
  // or one of them would be "missed". The one that screen keeps comes first.
  // A run that arrived twice for one runner is one, by the rule of every graded screen (academy/twins.ts): its km count once, and a
  // match or an answer on either recording is the run's.
  const seen = new Set<string>();
  const onScreen = buildSession(date, runs.map((r) => ({ ...r, laps: null, gps_points: null })), attendance, thatDay, club.groups).runs;
  const copies = keptCopies(onScreen.map((r) => byRun.get(r.id)!));
  const real = onScreen.filter((r) => !copies.has(r.id))
    .sort((a, b) => Number(a.dup) - Number(b.dup))
    .filter((r) => { const run = `${r.start}|${r.dist}|${r.dur}`; return !seen.has(run) && !!seen.add(run); }).map((r) => r.id);
  const counted = new Set(real), keptOf = (id: string) => copies.get(id) ?? id;
  const recordings = [...real, ...[...copies].flatMap(([copy, kept]) => (counted.has(kept) ? [copy] : []))];
  const found = await matchedRuns(db, recordings, (id) => plans.get(byRun.get(id)!.athlete_id)!.keys);
  const workoutRuns = [...new Set(found.marked.map(keptOf))], matched = new Set([...found.any].map(keptOf));
  const ofWorkout = new Set(workoutRuns);
  const [answers, laps] = await Promise.all([
    byIds<{ athlete_id: string; difficulty: number | null; pain: boolean | null }>(recordings.filter((id) => ofWorkout.has(keptOf(id))).map((id) => byRun.get(id)!).flatMap(feedbackKeysOf) as unknown as string[],
      (some) => db.from('workout_feedback').select('athlete_id, difficulty, pain').is('withdrawn_at', null).in('garmin_activity_id', some)),
    byIds<{ id: string; laps: unknown }>(workoutRuns.filter((id) => plans.get(byRun.get(id)!.athlete_id)!.fast !== null), (some) => db.from('athlete_activities').select('id, laps').in('id', some)),
  ]);

  const ran = new Set(workoutRuns.map((id) => byRun.get(id)!.athlete_id));
  // They ran, and no match can say that it was not the workout.
  const ranThatDay = new Set(real.map((id) => byRun.get(id)!.athlete_id)), hasMatch = new Set([...matched].map((id) => byRun.get(id)!.athlete_id));
  const movedHere = (id: string) => [...(week.moved.get(id) ?? [])].some(([key, day]) => day === date && plans.get(id)!.keys.has(key));
  const unsure = new Set([...ranThatDay].filter((id) => !hasMatch.has(id) || movedHere(id)));
  // Whoever is injured or on a break that day is not planned to run; whoever ran the workout all the same is in it.
  const away = await outOn(db as never, [...plans.keys()].filter((id) => !ran.has(id)), date);
  if (!away) throw new Error('who is out was not read');
  for (const g of groups.values()) g.ids = g.ids.filter((id) => !away.has(id));
  const pain = new Set(reports.map((r) => r.athlete_id));
  const effort = new Map<string, number[]>(), metres = new Map<string, number[]>(), fast = new Map<string, number[]>();
  for (const id of workoutRuns) if (byRun.get(id)!.distance) add(metres, byRun.get(id)!.athlete_id, byRun.get(id)!.distance!);
  for (const l of laps) {
    const pace = repPace(detectReps(normalizeStoredLaps(l.laps)));
    if (pace) add(fast, byRun.get(l.id)!.athlete_id, pace);
  }
  for (const a of answers) {
    if (typeof a.difficulty === 'number' && a.difficulty >= 1 && a.difficulty <= 10) add(effort, a.athlete_id, a.difficulty);
    if (a.pain === true) pain.add(a.athlete_id);
  }
  const syncedAt = new Map(people.map((p) => [p.id, Math.max(0, ...[p.has_garmin && p.garmin_last_sync_at, p.has_strava && p.strava_last_sync_at].map((t) => (t ? Date.parse(t) : 0)))]));

  const count = (ids: string[]): Counts => {
    // When the group was done: its middle finish, noon with no run.
    const ends = workoutRuns.map((id) => byRun.get(id)!).filter((r) => ids.includes(r.athlete_id))
      .map((r) => israelWallToUtc(date, r.start_time.slice(11, 16)).getTime() + (r.duration ?? 0) * 1000).sort((a, b) => a - b);
    const done = ends.length ? ends[Math.floor(ends.length / 2)] : israelWallToUtc(date, '12:00').getTime();
    const out = ids.filter((id) => !ran.has(id));
    const noData = out.filter((id) => unsure.has(id) || syncedAt.get(id)! < done).length;
    return { planned: ids.length, ran: ids.length - out.length, noData, missed: out.length - noData };
  };
  const said = (ids: string[]): Said | null => {
    const efforts = ids.flatMap((id) => (effort.has(id) ? [mean(effort.get(id)!)] : []));
    if (efforts.length < MIN_PEOPLE) return null;
    return { answered: efforts.length, effort: round(mean(efforts), 0.5), pain: ids.filter((id) => pain.has(id)).length };
  };
  const against = (ids: string[], planned: (s: Session) => number | null, actual: (id: string) => number | null, step: number): Measured | null => {
    const both = ids.filter((id) => planned(plans.get(id)!) !== null && actual(id) !== null);
    if (both.length < MIN_PEOPLE) return null;
    const to = (n: number) => Number(round(n, step).toFixed(1));
    return { runs: both.length, planned: to(mean(both.map((id) => planned(plans.get(id)!)!))), actual: to(mean(both.map((id) => actual(id)!))) };
  };
  /** The name most of them have: one that fewer than four have is somebody's own workout. */
  const nameOf = (ids: string[]): string | null => {
    const n = new Map<string, number>();
    for (const id of ids) { const name = plans.get(id)!.name; if (name) n.set(name, (n.get(name) ?? 0) + 1); }
    const [best] = [...n].sort((a, b) => b[1] - a[1]);
    return best && best[1] >= MIN_PEOPLE ? best[0] : null;
  };

  const all = [...groups].filter(([key, g]) => g.ids.length || key.startsWith('pack-')).sort(([a], [b]) => ORDER.indexOf(a.split('-')[0]) - ORDER.indexOf(b.split('-')[0]) || a.localeCompare(b));
  const big = all.filter(([, g]) => g.ids.length >= MIN_PEOPLE);
  const open = now.getTime() >= israelWallToUtc(next, ANSWERS_AT).getTime();
  const kept = open ? await keptAnswers(db, date, new Map(big.flatMap(([key, { ids }]): Array<[string, Kept | null]> => [
    [key, said(ids)],
    [`${key}/distance`, against(ids, (s) => s.km, (id) => (metres.has(id) ? metres.get(id)!.reduce((a, b) => a + b, 0) / 1000 : null), 0.1)],
    [`${key}/fastPace`, against(ids, (s) => s.fast, (id) => (fast.has(id) ? mean(fast.get(id)!) : null), 1)],
  ]))) : null;
  const saidIn = (key: string) => kept?.get(key) as Said | undefined;
  const answersOf = (key: string): Answers => (kept ? saidIn(key) ?? { withheld: 'few_answers' } : { withheld: 'not_yet' });
  const vsPlanOf = (key: string, ids: string[], planned: (s: Session) => number | null): Against => {
    if (ids.every((id) => planned(plans.get(id)!) === null)) return null;
    const m = kept?.get(key) as Measured | undefined;
    return m ? { planned: m.planned, actual: m.actual } : { withheld: kept ? 'few_runs' : 'not_yet' };
  };
  /** Out of what is shown and nothing else. */
  const together = (): Answers => {
    const list = big.flatMap(([key]) => saidIn(key) ?? []);
    const answered = list.reduce((n, a) => n + a.answered, 0);
    if (!answered) return { withheld: kept ? 'few_answers' : 'not_yet' };
    return { answered, effort: round(list.reduce((n, a) => n + a.effort * a.answered, 0) / answered, 0.5), pain: list.reduce((n, a) => n + a.pain, 0) };
  };
  const shown = big.map(([, g]) => g.ids);
  const total = shown.length ? { ...count(shown[0]), answers: together() } : null;
  if (total) for (const ids of shown.slice(1)) { const c = count(ids); for (const k of ['planned', 'ran', 'noData', 'missed'] as const) total[k] += c[k]; }
  return {
    date, state: date === today && !total?.ran ? 'no_runs_yet' : 'marked',
    workouts: [...new Set([...clubs.values()].flatMap((s) => (s?.name ? [s.name] : [])))],
    total,
    groups: all.map(([key, { name, kind, ids }]): GroupSummary => ({
      key, name, kind,
      ...(ids.length < MIN_PEOPLE ? { withheld: 'few_people' as const } : {
        workout: nameOf(ids), ...count(ids), answers: answersOf(key),
        vsPlan: { distance: vsPlanOf(`${key}/distance`, ids, (s) => s.km), fastPace: vsPlanOf(`${key}/fastPace`, ids, (s) => s.fast) },
      }),
    })),
  };
}

export interface TeamSummary {
  /** Every marked day from `from` to `to`, a day still to come too, oldest first. */
  marked: string[];
  /** The marked days that were asked for and are not in the future, newest first. */
  days: DaySummary[];
}

/** The marked days of a range, and the summary of those `pick` takes of them (given newest first; none = all). */
export async function teamSummary(db: Db, from: string, to: string, o: { now?: Date; pick?: (dates: string[]) => string[] } = {}): Promise<TeamSummary> {
  const now = o.now ?? new Date(), today = israelToday(now);
  const weeks = await readWeeks(db, from, to);
  const marked: string[] = [];
  let club: Club | undefined;
  for (let d = from; d <= to; d = addDaysToDateStr(d, 1)) {
    const week = weeks.get(weekOf(d));
    if (week && movedTo(week, d).length >= MIN_PEOPLE) club ??= await loadClub(db);
    if (isMarkedDay(week, d, club)) marked.push(d);
  }
  const past = marked.filter((d) => d <= today).reverse();
  const dates = o.pick ? o.pick(past) : past;
  if (!dates.length) return { marked, days: [] };
  const everybody = club ?? await loadClub(db);
  const days: DaySummary[] = [];
  for (let i = 0; i < dates.length; i += DAYS_AT_ONCE) {
    days.push(...await Promise.all(dates.slice(i, i + DAYS_AT_ONCE).map((d) => summarizeDay(db, everybody, d, weeks.get(weekOf(d))!, now))));
  }
  return { marked, days };
}
