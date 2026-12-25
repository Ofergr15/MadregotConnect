import type { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { isOnlineTrainee } from '@/lib/academy/online';
import { RUNS_ONLY_OR } from '@/lib/activities/sport';
import { COACH_ID } from '@/lib/constants';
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
import { addDaysToDateStr, getPlanWeekStart, israelToday } from '@/lib/utils';
import { youthAthleteIds } from '@/lib/youth/world';
import { detectReps, repPace } from './model';

/**
 * THE summary of a day with a marked workout (`isMarkedWorkout`, lib/plans/marked-workout.ts), per club pack and per
 * academy level: items 159 and 161. One engine for the staff's page (GET /api/quality-summary) and the 08:00 push
 * (./morning-summary.ts).
 *
 * Who is planned: whoever's OWN week that was given to them marks the day (an academy trainee, in their level), else the
 * club's published week for their pack of that day. Under-21 have no club week: only their own puts them in a group, and
 * nothing says so. Whoever is injured or on a break that day and did not run is not planned. Online trainees (isOnlineTrainee), whoever is not approved and whoever has no group are not in it.
 *
 * Groups only: no name and no id leaves this file, and a number that rests on fewer than `MIN_PEOPLE` people is a reason
 * instead. A total is the sum of what is shown, so nothing withheld can be found by subtracting. 
 * The answers are not live, or two looks with one answer between them would give that answer: each group's are counted once,
 * from 08:00 the next morning, and that count is kept (`app_settings`, the numbers only) and stays whatever one person then
 * does. It is counted again only when at least `MIN_PEOPLE` more have answered. Before that: 'not_yet'.
 *
 * `ran` + `noData` + `missed` = `planned`. No data = nothing connected, or nothing synced since the group finished: not
 * known, never "missed". What the plan or the runs do not say is null, never 0. Any read that fails throws.
 */
type Db = ReturnType<typeof createServerClient>;
export const MIN_PEOPLE = 4;
/** When a day's answers are counted: the next morning, with the push (QUALITY_SUMMARY_HOUR). */
const ANSWERS_AT = '08:00';
const PACKS: Pack[] = [1, 2, 3];
/** Days worked on side by side, and ids in one address. */
const DAYS_AT_ONCE = 3;
const IDS = 100;
const ORDER = ['pack', 'level'];

export interface Counts { planned: number; ran: number; noData: number; missed: number }
/** How many said how hard it was, their average (1-10, to half a point), and how many of the group reported pain that day. */
export type Answers = { answered: number; effort: number; pain: number } | { withheld: 'few_answers' | 'not_yet' };
export interface PlanActual { planned: number; actual: number }
/** Averages over the people whose run and plan both say it. km, and seconds per km of the fast part. null = nobody's does. */
export interface VsPlan { distance: PlanActual | null | { withheld: 'few_runs' }; fastPace: PlanActual | null | { withheld: 'few_runs' } }
export type GroupSummary = { key: string; name: string; kind: 'pack' | 'academy' } & ({ withheld: 'few_people' } | (Counts & { workout: string | null; answers: Answers; vsPlan: VsPlan }));
export interface DaySummary {
  date: string;
  /** 'no_runs_yet': today, before the first run of a group that is shown. */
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
interface Week { club: unknown; own: Map<string, unknown> }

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
function sessionOf(workouts: ParsedWorkout[] | undefined, weekStart: string, date: string): Session | null {
  const list = (workouts ?? []).filter((w) => isMarkedWorkout(w) && planDayKey(weekStart, w.dayOfWeek) === date);
  if (!list.length) return null;
  const m = list.map((w) => w.expectedDistanceM ?? 0);
  return {
    name: list.map((w) => (w.workoutName || w.name || '').trim()).filter(Boolean).join(' + ') || null,
    km: m.every((x) => x > 0) ? m.reduce((a, b) => a + b, 0) / 1000 : null,
    fast: plannedFast(list.flatMap((w) => w.steps ?? [])),
    keys: new Set(list.flatMap((w) => w.workoutKey ?? [])),
  };
}
const inPack = (week: Week, pack: Pack, date: string) => sessionOf(workoutPlanForGroup(week.club, pack)?.workouts, weekOf(date), date);
const inOwn = (own: unknown, date: string) =>
  PACKS.map((p) => sessionOf(workoutPlanForGroup(own, p)?.workouts, weekOf(date), date)).find((x) => x) ?? null; // one list, whatever pack it is stored under

/** A week stored as one list holds each pack's paces side by side: spelled out, as the watch senders do. */
function perPack(stored: unknown): unknown {
  const one = Array.isArray(stored) ? stored : (stored as { workouts?: unknown } | null)?.workouts;
  return Array.isArray(one) ? splitIntoGroups({ workouts: one as ParsedWorkout[] }) : stored;
}

/** The weeks as they were given: the club's published one, and each runner's own. */
async function readWeeks(db: Db, from: string, to: string): Promise<Map<string, Week>> {
  const starts: string[] = [];
  for (let w = weekOf(from); w <= to; w = addDaysToDateStr(w, 7)) starts.push(w);
  type Row = { id: string; athlete_id: string; week_start_date: string; status: string | null; parsed_workouts: unknown; created_at: string };
  const [club, rows] = await Promise.all([
    Promise.all(starts.map((w) => publishedClubWeek(db as never, w))),
    fetchAllRows<Row>((a, b) => db.from('weekly_plans').select('id, athlete_id, week_start_date, status, parsed_workouts, created_at')
      .eq('coach_id', COACH_ID).in('week_start_date', starts).not('athlete_id', 'is', null).order('created_at', { ascending: false }).order('id').range(a, b) as never),
  ]);
  const weeks = new Map(starts.map((w, i): [string, Week] => [w, { club: perPack(club[i]?.parsed ?? null), own: new Map() }]));
  for (const r of await givenPlans(db as never, rows)) { // newest first
    const own = weeks.get(r.week_start_date.slice(0, 10))?.own;
    if (own && !own.has(r.athlete_id)) own.set(r.athlete_id, r.parsed_workouts);
  }
  return weeks;
}

const isMarkedDay = (week: Week | undefined, date: string) =>
  !!week && (PACKS.some((p) => inPack(week, p, date)) || [...week.own.values()].some((own) => inOwn(own, date)));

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
  const [all, youth, groups, bands] = await Promise.all([
    fetchAllRows<Person>((from, to) => db.from('athletes')
      .select('id, approved, email, role, is_academy, academy_track, academy_band_id, group_id, created_at, has_garmin, has_strava, garmin_last_sync_at, strava_last_sync_at')
      .eq('status', 'active').order('id').range(from, to) as never),
    youthAthleteIds(db as never),
    db.from('groups').select('id, name'),
    db.from('academy_bands').select('id, name, band_number').order('sort_order'),
  ]);
  if (youth.failed) throw new Error('who is under 21 was not read');
  for (const r of [groups, bands]) if (r.error) throw r.error;
  const people = all.filter((p) => p.approved !== false && !isClubAccount(p.role) && !isFixtureEmail(p.email) && !isOnlineTrainee(p));
  const history = new Map<string, PackHistoryRow[]>();
  for (let i = 0; i < people.length; i += IDS) {
    for (const r of await readPackHistory(db as never, people.slice(i, i + IDS).map((p) => p.id), { orThrow: true })) history.set(r.athlete_id, [...(history.get(r.athlete_id) ?? []), r]);
  }
  return {
    people, youth: youth.ids, groups: (groups.data || []) as GroupRow[], bands: (bands.data || []) as Club['bands'], history,
    apple: await withAppleSource(db, people.map((p) => p.id)),
  };
}

/** Of these runs, the ones matched to a workout that is marked for their runner this day (`keysOf`). */
async function markedRuns(db: Db, runIds: string[], keysOf: (runId: string) => ReadonlySet<string>): Promise<string[]> {
  const rows = await byIds<{ activity_id: string; workout_key: string }>(runIds, (some) => db.from('activity_plan_matches').select('activity_id, workout_key').in('activity_id', some));
  return [...new Set(rows.filter((m) => keysOf(m.activity_id).has(m.workout_key)).map((m) => m.activity_id))];
}

type Said = { answered: number; effort: number; pain: number };
export const answersKey = (date: string) => `quality_summary_answers:${date}`;

/**
 * The answers a reader may see, per group: the kept count, or a first or a much later one, which is kept before it is
 * shown. Two readers at once: the one that wrote decides for both. Not stored = an error, or the next look would differ.
 */
async function keptAnswers(db: Db, date: string, now: ReadonlyMap<string, Said | null>): Promise<Map<string, Said>> {
  const key = answersKey(date);
  for (let turn = 0; turn < 3; turn++) {
    const { data, error } = await db.from('app_settings').select('value').eq('key', key).maybeSingle();
    if (error) throw error;
    const stored = (data as { value: string } | null)?.value;
    const kept = new Map(Object.entries(stored ? JSON.parse(stored) as Record<string, Said> : {}));
    const later = [...now].filter(([group, said]) => said && said.answered >= (kept.get(group)?.answered ?? 0) + MIN_PEOPLE);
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
  const [acts, att, reports] = await Promise.all([
    // start_time is the watch's own wall clock, so a plain range is the local day.
    db.from('athlete_activities').select('id, garmin_activity_id, athlete_id, start_time, distance, duration, average_pace, average_hr').or(RUNS_ONLY_OR)
      .gte('start_time', `${date}T00:00:00`).lt('start_time', `${next}T00:00:00`),
    // Attendance weeks start on Sunday; the day is an offset into the week.
    db.from('workout_attendance').select('athlete_id, group_label').eq('week_start_date', addDaysToDateStr(date, -dow)).eq('day_of_week', dow).eq('attending', true),
    db.from('pain_reports').select('athlete_id').is('withdrawn_at', null)
      .gte('created_at', israelWallToUtc(date, '00:00').toISOString()).lt('created_at', israelWallToUtc(next, '00:00').toISOString()),
  ]);
  for (const r of [acts, att, reports]) if (r.error) throw r.error;

  // Who is planned, and with whom.
  const thatDay = people.map((p) => ({ id: p.id, name: null, group_id: packOn(club.history.get(p.id) ?? [], p.group_id, date) }));
  const attendance = (att.data || []) as AttendanceRow[];
  const packOf = packPlacer(attendance, thatDay, club.groups);
  const clubs = new Map(PACKS.map((p) => [p, inPack(week, p, date)]));
  const groups = new Map<string, { name: string; kind: 'pack' | 'academy'; ids: string[] }>();
  for (const p of PACKS) if (clubs.get(p)) groups.set(`pack-${p}`, { name: `דבוקה ${p}`, kind: 'pack', ids: [] });
  for (const b of club.bands) groups.set(`level-${b.band_number}`, { name: b.name, kind: 'academy', ids: [] });
  const plans = new Map<string, Session>();
  for (const p of people) {
    const { pack } = packOf(p.id);
    const own = week.own.get(p.id);
    const plan = own !== undefined ? inOwn(own, date) : pack && !club.youth.has(p.id) ? clubs.get(pack) : null;
    if (!plan) continue;
    const band = own !== undefined && p.is_academy ? club.bands.find((b) => b.id === p.academy_band_id) : undefined;
    const key = band ? `level-${band.band_number}` : pack ? `pack-${pack}` : null;
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, { name: `דבוקה ${pack}`, kind: 'pack', ids: [] });
    groups.get(key)!.ids.push(p.id);
    plans.set(p.id, plan);
  }

  const runs = ((acts.data || []) as Array<Omit<ActivityRow, 'gps_points' | 'laps'> & { garmin_activity_id: number | string }>).filter((r) => plans.has(r.athlete_id));
  const byRun = new Map(runs.map((r) => [r.id, r]));
  // One run on two accounts counts once, and a stub is no run: as on the session's own screen.
  const real = buildSession(date, runs.map((r) => ({ ...r, laps: null, gps_points: null })), attendance, thatDay, club.groups).runs.filter((r) => !r.dup).map((r) => r.id);
  const workoutRuns = await markedRuns(db, real, (id) => plans.get(byRun.get(id)!.athlete_id)!.keys);
  const [answers, laps] = await Promise.all([
    byIds<{ athlete_id: string; difficulty: number | null; pain: boolean | null }>(workoutRuns.map((id) => byRun.get(id)!.garmin_activity_id as string).filter(Boolean),
      (some) => db.from('workout_feedback').select('athlete_id, difficulty, pain').is('withdrawn_at', null).in('garmin_activity_id', some)),
    byIds<{ id: string; laps: unknown }>(workoutRuns.filter((id) => plans.get(byRun.get(id)!.athlete_id)!.fast !== null), (some) => db.from('athlete_activities').select('id, laps').in('id', some)),
  ]);

  const ran = new Set(real.map((id) => byRun.get(id)!.athlete_id));
  // Whoever is injured or on a break that day is not planned to run; whoever ran all the same is in it.
  const away = await outOn(db as never, [...plans.keys()].filter((id) => !ran.has(id)), date);
  if (!away) throw new Error('who is out was not read');
  for (const g of groups.values()) g.ids = g.ids.filter((id) => !away.has(id));
  const pain = new Set(((reports.data || []) as Array<{ athlete_id: string }>).map((r) => r.athlete_id));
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
    const ends = real.map((id) => byRun.get(id)!).filter((r) => ids.includes(r.athlete_id))
      .map((r) => israelWallToUtc(date, r.start_time.slice(11, 16)).getTime() + (r.duration ?? 0) * 1000).sort((a, b) => a - b);
    const done = ends.length ? ends[Math.floor(ends.length / 2)] : israelWallToUtc(date, '12:00').getTime();
    const out = ids.filter((id) => !ran.has(id));
    const noData = out.filter((id) => syncedAt.get(id)! < done).length;
    return { planned: ids.length, ran: ids.length - out.length, noData, missed: out.length - noData };
  };
  const said = (ids: string[]): Said | null => {
    const efforts = ids.flatMap((id) => (effort.has(id) ? [mean(effort.get(id)!)] : []));
    if (efforts.length < MIN_PEOPLE) return null;
    return { answered: efforts.length, effort: round(mean(efforts), 0.5), pain: ids.filter((id) => pain.has(id)).length };
  };
  const against = (ids: string[], planned: (s: Session) => number | null, actual: (id: string) => number | null, step: number): PlanActual | null | { withheld: 'few_runs' } => {
    const asked = ids.filter((id) => planned(plans.get(id)!) !== null);
    if (!asked.length) return null;
    const both = asked.filter((id) => actual(id) !== null);
    if (both.length < MIN_PEOPLE) return { withheld: 'few_runs' };
    const to = (n: number) => Number(round(n, step).toFixed(1));
    return { planned: to(mean(both.map((id) => planned(plans.get(id)!)!))), actual: to(mean(both.map((id) => actual(id)!))) };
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
  const kept = open ? await keptAnswers(db, date, new Map(big.map(([key, g]) => [key, said(g.ids)]))) : null;
  const answersOf = (key: string): Answers => (kept ? kept.get(key) ?? { withheld: 'few_answers' } : { withheld: 'not_yet' });
  /** Out of what is shown and nothing else. */
  const together = (): Answers => {
    const list = big.flatMap(([key]) => kept?.get(key) ?? []);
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
        vsPlan: {
          distance: against(ids, (s) => s.km, (id) => (metres.has(id) ? metres.get(id)!.reduce((a, b) => a + b, 0) / 1000 : null), 0.1),
          fastPace: against(ids, (s) => s.fast, (id) => (fast.has(id) ? mean(fast.get(id)!) : null), 1),
        },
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
  for (let d = from; d <= to; d = addDaysToDateStr(d, 1)) if (isMarkedDay(weeks.get(weekOf(d)), d)) marked.push(d);
  const past = marked.filter((d) => d <= today).reverse();
  const dates = o.pick ? o.pick(past) : past;
  if (!dates.length) return { marked, days: [] };
  const club = await loadClub(db);
  const days: DaySummary[] = [];
  for (let i = 0; i < dates.length; i += DAYS_AT_ONCE) {
    days.push(...await Promise.all(dates.slice(i, i + DAYS_AT_ONCE).map((d) => summarizeDay(db, club, d, weeks.get(weekOf(d))!, now))));
  }
  return { marked, days };
}
