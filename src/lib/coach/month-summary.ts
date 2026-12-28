/**
 * The month of a pack, of the club's runners, or of a coach's own trainees (W1): totals, the month's weeks, the days of the
 * week they ran on, and a few insights by fixed rules (no AI). One runner's month is runner-month.ts; this is the group's.
 *
 *  - The month is the calendar month in Israel, up to today. Its weeks are plan weeks, Sunday to Saturday, cut to the
 *    month's own days, so the weeks add up to the month.
 *  - Planned and done are the grid's (`loadGradedWeeks`, `runnerCells`): a session is counted once its day is over, or
 *    once it was run. An optional session is never asked for. A ride is no run (isRunType), a copy of a run is not a run.
 *  - "Against the month before" counts the same days of it (1st to 26th against 1st to 26th), and only whoever was here
 *    for both: people who joined do not make a month bigger.
 *  - Asked for alone, a pack of fewer than PACK_MIN_MEMBERS has no numbers, names or insights at all. In the club's list its
 *    runners are counted and named with everybody else, and nothing says how many are its own.
 *  - A session of a day somebody is known to have been away is not asked of them. A break that was ended by hand, or an injury that
 *    was cleared, leaves no first day behind: its sessions are counted (the screen says so).
 *  - "No recorded run" is said only of somebody known to be active through all of those days, in a month that is over too.
 *  - "Came back" is said only of somebody who recorded a run before, and connected no watch and no Strava since the month before began.
 *  - Nobody is compared on how well they kept to the plan: planned and done are the group's only. A name is there for no
 *    recorded run, for a big rise in km and for a return, in the order of the names.
 *  - A youth is in none of it: not named and not counted (`youthLeftOut` says so).
 *  - The people are today's members, also for a month that is over.
 *
 * The week (week-summary.ts) is the same build with other days and WEEK rules; everything above holds for it too.
 */
import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { RUNS_ONLY_OR, isRunType } from '@/lib/activities/sport';
import { PACK_MIN_MEMBERS } from '@/lib/club/pack-week';
import { countedMembers } from '@/lib/packs/counted';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { addDaysToDateStr, israelToday, resolveGroup } from '@/lib/utils';
import { youthAthleteIds } from '@/lib/youth/world';
import { loadGradedWeeks, type GradedRunner } from './graded-weeks-server';
import { monthPlanWeeks } from './runner-month';
import { runnerCells, type GridCell } from './team-grid';

type Db = ReturnType<typeof createServerClient>;

/** This many days with no recorded run, at the end of the days shown, is said by name. */
export const QUIET_DAYS = 14;
/** A rise in km that is said by name: half as much again, and this many km more, over at least this many km. */
export const RISE_SHARE = 1.5;
export const RISE_KM = 40;
/** Runs in the month of somebody who came back. */
export const BACK_RUNS = 3;
/** The group's km moved enough to be an insight, in percent. */
export const CHANGE_PCT = 10;

/** The limits of one kind of summary. The month's are the ones above. */
export interface SummaryRules {
  quietDays: number;
  riseKm: number;
  /** This many days have to be held against the time before for a rise to be said. */
  riseDays: number;
  backRuns: number;
  /** And this many for the group's km. */
  changeDays: number;
  /** Runs are known from this day: a return is somebody with none from it until the days shown. */
  lookback: string;
  /** Say by name who ran, with their km and runs. */
  ran: boolean;
}
const monthRules = (w: MonthWindow): SummaryRules =>
  ({ quietDays: QUIET_DAYS, riseKm: RISE_KM, riseDays: QUIET_DAYS, backRuns: BACK_RUNS, changeDays: 1, lookback: w.previous.from, ran: false });

export type MonthSide = 'club' | 'academy';

export interface MonthPerson { id: string; name: string; avatarUrl: string | null; pack: number | null }

export type MonthInsight =
  /** Whoever was here for both: their km now and in the same days of the month before. */
  | { code: 'km_change'; km: number; previousKm: number; pct: number }
  | { code: 'sessions'; done: number; planned: number }
  | { code: 'everybody_ran'; runners: number }
  /** The whole week of the month with the most km. */
  | { code: 'best_week'; from: string; to: string; km: number }
  /** 0 = Sunday. */
  | { code: 'top_day'; weekday: number; runs: number }
  /** `others`: how many more there are, whom this account does not see by name. `lastRun` null = none since the month before began. */
  | { code: 'no_run'; days: number; people: Array<MonthPerson & { lastRun: string | null }>; others: number }
  | { code: 'km_rise'; people: Array<MonthPerson & { km: number; previousKm: number }>; others: number }
  | { code: 'came_back'; people: Array<MonthPerson & { runs: number }>; others: number }
  /** The week only. No `km` and `runs` where they would give away a few people (`givesAway`). */
  | { code: 'ran'; people: Array<MonthPerson & { km?: number; runs?: number }>; others: number };

export interface MonthTotals {
  /** Whoever ran at least once. */
  ran: number;
  onBreak: number;
  runs: number;
  km: number;
  /** Planned km of the days that are over; null when nothing was planned, or a pack's paces are not known. */
  plannedKm: number | null;
  sessionsPlanned: number;
  sessionsDone: number;
}

export interface MonthPart { from: string; to: string; km: number; runs: number; ran: number; sessionsPlanned: number; sessionsDone: number }

export interface MonthSummary {
  month: string;
  from: string;
  /** The last day counted: the month's last, or today. */
  through: string;
  complete: boolean;
  runners: number;
  /** One pack was asked for and it has fewer than 4: every number below is null or empty. */
  hidden: boolean;
  youthLeftOut: boolean;
  totals: MonthTotals | null;
  previous: { month: string; through: string; runners: number; km: number; nowKm: number } | null;
  weeks: MonthPart[];
  /** Runs by day of the week, Sunday first. */
  byDay: number[] | null;
  insights: MonthInsight[];
}

const km1 = (metres: number) => Math.round(metres / 100) / 10;
const r1 = (km: number) => Math.round(km * 10) / 10;
const pad = (n: number) => String(n).padStart(2, '0');

export function lastDayOf(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
}

export function monthBefore(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
}

export interface MonthWindow {
  month: string; from: string; through: string; complete: boolean;
  previous: { month: string; from: string; through: string };
  /** The last day held against the time before; unset = `through`. Before `from`: nothing is held yet. */
  compareTo?: string;
}

/** The days of a month up to today, and the same days of the month before. Pure. */
export function monthWindow(month: string, today: string): MonthWindow {
  const last = lastDayOf(month);
  const through = today < last ? today : last;
  const before = monthBefore(month);
  const beforeLast = lastDayOf(before);
  const sameDay = `${before}-${through.slice(8)}`;
  return {
    month, from: `${month}-01`, through, complete: today > last,
    previous: { month: before, from: `${before}-01`, through: through === last || sameDay > beforeLast ? beforeLast : sameDay },
  };
}

/** The month's plan weeks, each cut to the month's own days. Pure. */
export function monthParts(w: Pick<MonthWindow, 'month' | 'from' | 'through'>): Array<{ from: string; to: string }> {
  return monthPlanWeeks(w.month).filter((s) => s <= w.through).map((s) => {
    const end = addDaysToDateStr(s, 6);
    return { from: s < w.from ? w.from : s, to: end > w.through ? w.through : end };
  });
}

/**
 * Sessions asked for and done among one runner's cells: a day still going counts only once it was run. A day's second workout
 * (`sameDay`) is one more, by its own colour, but for one that could not be judged. Pure.
 */
export function dueSessions(cells: GridCell[], today: string, ungraded: ReadonlySet<string> = new Set()): { planned: number; done: number; plannedKm: number } {
  const out = { planned: 0, done: 0, plannedKm: 0 };
  const add = (c: GridCell, unread: boolean) => {
    if (c.kind !== 'planned' || c.optional || c.notJudged) return;
    const done = unread || (c.color != null && c.color !== 'red' && c.color !== 'grey');
    if (!done && c.date >= today) return;
    out.planned += 1;
    if (done) out.done += 1;
    out.plannedKm += c.plannedKm ?? 0;
  };
  for (const c of cells) {
    add(c, ungraded.has(c.date));
    // Only a week of their own has a second workout, and such a week is always graded.
    for (const other of c.sameDay ?? []) add(other, false);
  }
  return out;
}

const between = <T extends { date: string }>(list: T[], from: string, to: string) => list.filter((x) => x.date >= from && x.date <= to);
const metres = (runs: Array<{ distance: number }>) => runs.reduce((t, r) => t + (r.distance > 0 ? r.distance : 0), 0);
const weekday = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay();
const dayCount = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000) + 1;

/** Known to be away that day. */
const isAway = (r: GradedRunner, date: string) => !!r.away && (!r.away.from || date >= r.away.from) && (!r.away.until || date <= r.away.until);

/** The one entry with the highest value, or null when two share it. */
function single<T>(list: T[], value: (x: T) => number): T | null {
  const top = Math.max(...list.map(value));
  const at = list.filter((x) => value(x) === top);
  return at.length === 1 ? at[0] : null;
}

/** The group's month out of its runners' graded weeks, which cover the month before too. Pure. */
export function buildMonthSummary(o: {
  runners: GradedRunner[];
  window: MonthWindow;
  today: string;
  /** A pack: hidden under PACK_MIN_MEMBERS. */
  pack: boolean;
  youthLeftOut?: boolean;
  /** Who recorded before the month before, with nothing connected since (`recordedBefore`): only they can have come back. */
  recorded?: ReadonlySet<string>;
  /** Whom this account does not see by name. */
  nameless?: (r: GradedRunner) => boolean;
  /** Unset = the month's rules, and its plan weeks. */
  rules?: SummaryRules;
  parts?: Array<{ from: string; to: string }>;
  /** The club's whole list, where a pack under PACK_MIN_MEMBERS is counted and its runners named. */
  wholeClub?: boolean;
}): MonthSummary {
  const { window: w, today } = o;
  const rules = o.rules ?? monthRules(w);
  const base = { month: w.month, from: w.from, through: w.through, complete: w.complete, runners: o.runners.length, youthLeftOut: !!o.youthLeftOut };
  if (o.pack && o.runners.length < PACK_MIN_MEMBERS) {
    return { ...base, hidden: true, totals: null, previous: null, weeks: [], byDay: null, insights: [] };
  }
  const days = Array.from({ length: dayCount(w.from, w.through) }, (_, i) => addDaysToDateStr(w.from, i));
  const compareTo = w.compareTo ?? w.through;
  const people = o.runners.map((r) => {
    const all = r.runs.filter((x) => isRunType(x.activityType));
    const runs = between(all, w.from, w.through);
    const { cells, ungraded } = runnerCells(days, today, r.weeks, all);
    return {
      r, runs, cells: cells.filter((c) => !isAway(r, c.date)), ungraded,
      km: metres(runs),
      comparedKm: metres(between(runs, w.from, compareTo)),
      previousKm: metres(between(all, w.previous.from, w.previous.through)),
      ranBefore: all.some((x) => x.date >= rules.lookback && x.date < w.from),
      lastRun: all.filter((x) => x.date >= rules.lookback && x.date <= w.through).reduce<string | null>((l, x) => (l && l > x.date ? l : x.date), null),
      /** Here since the month before began. */
      both: !r.joined || r.joined.slice(0, 10) <= w.previous.from,
      kmUnknown: r.weeks.some((g) => g.noKmShare && g.week <= w.through && addDaysToDateStr(g.week, 6) >= w.from),
      away: r.availability !== 'active',
      activeSince: r.availabilitySince ?? null,
    };
  });

  const weeks = (o.parts ?? monthParts(w)).map(({ from, to }): MonthPart => {
    const part = { from, to, km: 0, runs: 0, ran: 0, sessionsPlanned: 0, sessionsDone: 0 };
    let m = 0;
    for (const p of people) {
      const runs = between(p.runs, from, to);
      const due = dueSessions(between(p.cells, from, to), today, p.ungraded);
      m += metres(runs);
      part.runs += runs.length;
      if (runs.length) part.ran += 1;
      part.sessionsPlanned += due.planned;
      part.sessionsDone += due.done;
    }
    return { ...part, km: km1(m) };
  });

  const byDay = [0, 0, 0, 0, 0, 0, 0];
  for (const p of people) for (const x of p.runs) byDay[weekday(x.date)] += 1;
  const plannedKm = r1(people.reduce((t, p) => t + dueSessions(p.cells, today, p.ungraded).plannedKm, 0));
  const totals: MonthTotals = {
    ran: people.filter((p) => p.runs.length).length,
    onBreak: people.filter((p) => p.away).length,
    runs: people.reduce((t, p) => t + p.runs.length, 0),
    km: km1(people.reduce((t, p) => t + p.km, 0)),
    plannedKm: plannedKm > 0 && !people.some((p) => p.kmUnknown) ? plannedKm : null,
    sessionsPlanned: weeks.reduce((t, x) => t + x.sessionsPlanned, 0),
    sessionsDone: weeks.reduce((t, x) => t + x.sessionsDone, 0),
  };
  const both = people.filter((p) => p.both);
  const previousKm = km1(both.reduce((t, p) => t + p.previousKm, 0));
  // Two or three who were here for both are those two or three, not the pack.
  const comparedDays = Math.max(0, dayCount(w.from, compareTo));
  const comparable = comparedDays > 0 && both.length > 0 && (!o.pack || both.length >= PACK_MIN_MEMBERS);
  const previous = comparable
    ? { month: w.previous.month, through: w.previous.through, runners: both.length, km: previousKm, nowKm: km1(both.reduce((t, p) => t + p.comparedKm, 0)) }
    : null;

  const insights: MonthInsight[] = [];
  if (previous && previous.km > 0 && comparedDays >= rules.changeDays) {
    const pct = Math.round(((previous.nowKm - previous.km) / previous.km) * 100);
    if (Math.abs(pct) >= CHANGE_PCT) insights.push({ code: 'km_change', km: previous.nowKm, previousKm: previous.km, pct });
  }
  if (totals.sessionsPlanned > 0) insights.push({ code: 'sessions', done: totals.sessionsDone, planned: totals.sessionsPlanned });
  if (people.length > 1 && totals.ran === people.length) insights.push({ code: 'everybody_ran', runners: people.length });
  const whole = weeks.filter((x) => dayCount(x.from, x.to) === 7 && x.to < today);
  if (whole.length > 1) {
    const best = single(whole, (x) => x.km);
    if (best && best.km > 0) insights.push({ code: 'best_week', from: best.from, to: best.to, km: best.km });
  }
  const top = single(byDay.map((runs, day) => ({ runs, day })), (x) => x.runs);
  if (top && top.runs >= 5) insights.push({ code: 'top_day', weekday: top.day, runs: top.runs });

  type P = (typeof people)[number];
  const named = <X extends object>(list: P[], more: (p: P) => X) => {
    const shown = list.filter((p) => !o.nameless?.(p.r)).sort((a, b) => a.r.name.localeCompare(b.r.name, 'he') || a.r.id.localeCompare(b.r.id));
    return { people: shown.map((p) => ({ id: p.r.id, name: p.r.name, avatarUrl: p.r.avatarUrl, pack: p.r.squad, ...more(p) })), others: list.length - shown.length };
  };
  const since = addDaysToDateStr(w.through, -(rules.quietDays - 1));
  // The day they joined or later: they had less than the whole time to run in.
  const quiet = people.filter((p) => !p.away && (!p.activeSince || p.activeSince <= since) && (!p.r.joined || p.r.joined.slice(0, 10) <= since) && (!p.lastRun || p.lastRun < since));
  if (quiet.length) insights.push({ code: 'no_run', days: rules.quietDays, ...named(quiet, (p) => ({ lastRun: p.lastRun })) });
  // The first days of a month are too few to say that somebody's km rose.
  const rose = comparedDays < rules.riseDays ? [] : both.filter((p) => p.previousKm >= rules.riseKm * 1000 && p.km >= p.previousKm * RISE_SHARE && p.km - p.previousKm >= rules.riseKm * 1000);
  if (rose.length) insights.push({ code: 'km_rise', ...named(rose, (p) => ({ km: km1(p.km), previousKm: km1(p.previousKm) })) });
  const back = both.filter((p) => !p.ranBefore && p.runs.length >= rules.backRuns && !!o.recorded?.has(p.r.id));
  if (back.length) insights.push({ code: 'came_back', ...named(back, (p) => ({ runs: p.runs.length })) });
  const ran = rules.ran ? people.filter((p) => p.runs.length) : [];
  // What a total leaves after the people named with their km is whoever is not named. Under PACK_MIN_MEMBERS of them in one pack, or a pack
  // that is hidden when asked for alone, is a few people's km: then nobody's km and runs are said, only who ran.
  const givesAway = [...new Set(ran.map((p) => p.r.groupId))].some((g) => {
    const unnamed = ran.filter((p) => p.r.groupId === g && o.nameless?.(p.r)).length;
    return (unnamed > 0 && unnamed < PACK_MIN_MEMBERS) || (!!o.wholeClub && people.filter((p) => p.r.groupId === g).length < PACK_MIN_MEMBERS);
  });
  if (ran.length) insights.push({ code: 'ran', ...named(ran, (p) => (givesAway ? {} : { km: km1(p.km), runs: p.runs.length })) });

  return { ...base, hidden: false, totals, previous, weeks, byDay, insights };
}

export interface MonthPack { id: string; number: number }

/** The club's numbered packs, in their order. */
export async function clubPacks(db: Db): Promise<MonthPack[]> {
  const { data, error } = await db.from('groups').select('id, name').eq('coach_id', COACH_ID).order('id');
  if (error) throw error;
  return ((data || []) as Array<{ id: string; name: string | null }>)
    .map((g) => ({ id: g.id, number: resolveGroup(g.name ?? undefined).index + 1 }))
    .filter((g) => g.number > 0)
    .sort((a, b) => a.number - b.number);
}

/**
 * Of these runners, who had a recorded run (a ride is not one) before `day` and connected no watch and no Strava from it on. Without that, an empty month is
 * one that nothing was connected in, not one they did not run in. When it was connected is not kept yet (before 192): nobody.
 */
export async function recordedBefore(db: Db, ids: string[], day: string): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const { data, error } = await db.from('athletes').select('id, garmin_connected_at, strava_connected_at').in('id', ids);
  if (error) {
    if (isMissingColumn(error)) return new Set();
    throw error;
  }
  const since = (at: string | null) => !!at && israelToday(new Date(at)) >= day;
  const before = ((data || []) as Array<{ id: string; garmin_connected_at: string | null; strava_connected_at: string | null }>)
    .filter((a) => !since(a.garmin_connected_at) && !since(a.strava_connected_at));
  const had = await Promise.all(before.map(async (a) => {
    const res = await db.from('athlete_activities').select('id').eq('athlete_id', a.id).or(RUNS_ONLY_OR).lt('start_time', `${day}T00:00:00Z`).limit(1);
    if (res.error) throw res.error;
    return (res.data || []).length ? a.id : null;
  }));
  return new Set(had.filter((id): id is string => !!id));
}

export interface SummaryAsk {
  side: MonthSide;
  /** The caller's (staffAthleteScope); the club's side is whoever is in a numbered pack. */
  scope: Set<string> | null;
  groupId?: string | null;
  now?: Date;
  /** May this account read an academy trainee's name in the club's list. */
  namesAcademy: boolean;
}

/** Reads and builds the month. */
export async function computeMonthSummary(db: Db, o: SummaryAsk & { month?: string | null }): Promise<MonthSummary> {
  const today = israelToday(o.now);
  const w = monthWindow(o.month || today.slice(0, 7), today);
  const weeks = [...new Set([...monthPlanWeeks(w.previous.month), ...monthPlanWeeks(w.month)])].filter((s) => s <= w.through);
  return computeSummary(db, o, { window: w, today, weeks });
}

/** The reads of a month or a week. `weeks`: the plan weeks to read, which cover the lookback. */
export async function computeSummary(db: Db, o: SummaryAsk, span: { window: MonthWindow; today: string; weeks: string[]; rules?: SummaryRules; parts?: Array<{ from: string; to: string }> }): Promise<MonthSummary> {
  const { window: w, today, weeks } = span;
  const rules = span.rules ?? monthRules(w);
  const [graded, youth, counted] = await Promise.all([
    // Pages its own reads: a read past 1,000 rows is not cut short.
    loadGradedWeeks(db, { weeks, runsTo: today, scope: o.scope, groupId: o.groupId, strict: true, needsAvailability: true }),
    youthAthleteIds(db),
    o.side === 'club' ? countedMembers(db) : null,
  ]);
  // Not known who is a youth: no summary, never one with them in it.
  if (youth.failed) throw new Error('youth not read');
  const counts = counted && new Set(counted.map((m) => m.id));
  const here = graded.filter((r) => (o.side === 'academy' || r.squad != null) && (!counts || counts.has(r.id)));
  const runners = here.filter((r) => !youth.ids.has(r.id));
  const quietBefore = runners.filter((r) => r.runs.filter((x) => x.date >= w.from && x.date <= w.through).length >= rules.backRuns
    && !r.runs.some((x) => isRunType(x.activityType) && x.date >= rules.lookback && x.date < w.from)).map((r) => r.id);
  return buildMonthSummary({
    recorded: await recordedBefore(db, quietBefore, rules.lookback),
    rules, parts: span.parts, runners, window: w, today, pack: !!o.groupId, wholeClub: o.side === 'club' && !o.groupId, youthLeftOut: runners.length < here.length,
    nameless: o.side === 'club' && !o.namesAcademy ? (r) => !!r.academy : undefined,
  });
}
