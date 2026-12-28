/**
 * The trainee's "לוח" (trainee-experience-v2 screens 2 and 3), the parts that are
 * arithmetic: one planned session graded the way the week strip grades it, the "▼ 6.2
 * ק״מ במקום 8" line, the rest days of a week, and the month's grid and the sentence
 * under it. Pure, clock passed in; the routes read, this decides.
 *
 * The week board and the month grid grade every session through `boardRow`, so a day
 * cannot be green in the month and yellow in its week.
 */

import { addDaysToDateStr } from '@/lib/utils';
import { complianceOf, type Compliance, type ComplianceColor, type WrittenRange } from './compliance';

/** What `boardRow` needs of an adherence row (lib/academy/report.ts WorkoutAdherenceRow). */
export interface BoardRowInput {
  date: string;
  completed: boolean;
  /** `written`: the coach wrote it as a range (adherence.ts). */
  distance: { plannedMin: number; plannedMax: number; actual: number | null; written?: true };
  duration: { planned: number; plannedMax?: number; actual: number | null; estimated: boolean; written?: true };
  /** `distanceFromCoach`: the coach wrote these km, one number or a range. */
  planned?: { distanceFromCoach?: true };
  /** A run with no distance (adherence.ts): done with nothing to measure, or judged by its minutes. */
  noDistance?: true;
  byMinutes?: true;
}

/** Both ends of what the coach wrote as a range. Absent: a single number, or only this app's estimate. */
export interface PlannedRangeFields {
  plannedMinM?: number;
  plannedMaxM?: number;
  plannedMinSec?: number;
  plannedMaxSec?: number;
}

/** The answers' range fields of a row, beside `plannedM` / `plannedSec` (which keep their meaning). */
export function plannedRangeFields(row: Pick<BoardRowInput, 'distance' | 'duration'>, opts: { withTime?: boolean } = {}): PlannedRangeFields {
  const { distance: d, duration: t } = row;
  return {
    ...(d.written ? { plannedMinM: d.plannedMin, plannedMaxM: d.plannedMax } : {}),
    ...(opts.withTime !== false && t.written && t.plannedMax ? { plannedMinSec: t.planned, plannedMaxSec: t.plannedMax } : {}),
  };
}

/** The low and high ends of a week's planned km, over its counted rows: one number adds itself to both. */
export function plannedKmEnds(rows: Array<PlannedRangeFields & { plannedM: number | null }>): { plannedKmMin: number; plannedKmMax: number } {
  const km = (end: 'plannedMinM' | 'plannedMaxM') => Math.round(rows.reduce((t, r) => t + (r[end] ?? r.plannedM ?? 0), 0) / 100) / 10;
  return { plannedKmMin: km('plannedMinM'), plannedKmMax: km('plannedMaxM') };
}

/** The range the session is judged on: the km when the coach wrote km, else the time. Null: judged on one number. */
export function writtenRange(row: Pick<BoardRowInput, 'distance' | 'duration' | 'planned'>): WrittenRange | null {
  const f = plannedRangeFields(row);
  if (f.plannedMinM != null && f.plannedMaxM != null) return { measure: 'distance', min: f.plannedMinM, max: f.plannedMaxM };
  if (row.planned?.distanceFromCoach || f.plannedMinSec == null || f.plannedMaxSec == null) return null;
  return { measure: 'time', min: f.plannedMinSec, max: f.plannedMaxSec };
}

export interface BoardRow extends PlannedRangeFields {
  plannedM: number | null;
  actualM: number | null;
  plannedSec: number | null;
  actualSec: number | null;
  compliance: Compliance;
  /**
   * Why a session not run is not "לא בוצע": `optional` (an "ערב - אופציה" — said even when
   * it was run), `beforeJoin` (the day is before the trainee joined the academy), `noData`
   * (the watch stopped sending, or none was ever connected, so a run may well have happened). Never red, never in
   * the planned totals.
   */
  excuse?: RowExcuse;
}

export type RowExcuse = 'optional' | 'beforeJoin' | 'noData';

/** What can excuse a session (`boardRow`'s fourth argument). */
export interface BoardRowContext {
  optional?: boolean;
  /** athletes.academy_joined_on: days before it are not graded. */
  joinedOn?: string | null;
  /** The first day the watch stopped sending (data-feed.ts; `NEVER_CAME` when nothing is connected): days from it are not "not done". */
  feedLostOn?: string | null;
}

/** The excuse for a session, or none (pure, `boardRow`'s rule). */
export function rowExcuse(date: string, today: string, completed: boolean, ctx?: BoardRowContext | null): RowExcuse | undefined {
  if (!ctx) return undefined;
  if (ctx.optional) return 'optional';
  if (completed) return undefined;
  if (ctx.joinedOn && date < ctx.joinedOn) return 'beforeJoin';
  if (ctx.feedLostOn && date >= ctx.feedLostOn && date < today) return 'noData';
  return undefined;
}

/**
 * One planned session as the board shows it: the planned and done distance and time, and
 * its compliance colour. Measured on what the plan was written in (complianceOf): a
 * session whose time the plan never stated is judged on distance.
 *
 * `size` is the session as the home card and screen 4 size it (book-steps sessionSize):
 * when given, the board prints and grades THAT, so "10.6 ק״מ · כ־51 דק׳" on the home is
 * not "11 ק״מ" on the board. The adherence row's own estimate is the fallback.
 */
export function boardRow(
  row: BoardRowInput,
  today: string,
  size?: { distanceM: number; durationSec: number } | null,
  ctx?: BoardRowContext | null,
): BoardRow {
  const plannedM = (size?.distanceM || (row.distance.plannedMin + row.distance.plannedMax) / 2) || null;
  const plannedSec = (size?.durationSec || row.duration.planned) || null;
  const range = plannedRangeFields(row);
  const excuse = rowExcuse(row.date, today, row.completed, ctx);
  if (excuse && !row.completed) {
    return {
      plannedM, actualM: null, plannedSec, actualSec: null, ...range, excuse,
      compliance: { color: 'grey', caret: null, ratio: null, measure: null },
    };
  }
  return {
    plannedM,
    actualM: row.distance.actual,
    plannedSec,
    actualSec: row.duration.actual,
    ...range,
    ...(excuse ? { excuse } : {}),
    compliance: complianceOf({
      date: row.date,
      today,
      completed: row.completed,
      plannedM,
      actualM: row.distance.actual,
      plannedSec,
      actualSec: row.duration.actual,
      plannedInTime: !!row.byMinutes || (!row.duration.estimated && !(plannedM && plannedM > 0)),
      ...(row.noDistance ? { noDistance: true as const } : {}),
      range: writtenRange(row),
    }),
  };
}

/** Run, and not just "planned": what counts as done on the board. */
export function isDone(color: ComplianceColor): boolean {
  return color === 'green' || color === 'yellow' || color === 'orange';
}

/**
 * The "▼ 6.2 ק״מ במקום 8" of a session run a bit or far off the plan, in the units the
 * plan was written in (kilometres, or minutes for a session planned in time). The numbers
 * travel as text, rounded the way the row prints them; the words are the screen's.
 * Null on green, red and grey. A session written as a range names the end that was missed
 * ("▼ 7 ק״מ במקום 8" of 8–13): one number, which every version of the screen prints right.
 */
export interface OffLine {
  caret: 'up' | 'down';
  unit: 'km' | 'min';
  actual: string;
  planned: string;
}

/** `6230` → `6.2`, `8000` → `8`. */
export function kmLabel(metres: number): string {
  const v = Math.round(metres / 100) / 10;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

export function offLineOf(r: BoardRow): OffLine | null {
  const c = r.compliance;
  if (!c.caret || (c.color !== 'yellow' && c.color !== 'orange')) return null;
  const missed = (min?: number, max?: number) => (c.caret === 'down' ? min : max);
  if (c.measure === 'time') {
    const plannedSec = missed(r.plannedMinSec, r.plannedMaxSec) ?? r.plannedSec;
    if (r.actualSec == null || !plannedSec) return null;
    return { caret: c.caret, unit: 'min', actual: String(Math.round(r.actualSec / 60)), planned: String(Math.round(plannedSec / 60)) };
  }
  const plannedM = missed(r.plannedMinM, r.plannedMaxM) ?? r.plannedM;
  if (r.actualM == null || !plannedM) return null;
  return { caret: c.caret, unit: 'km', actual: kmLabel(r.actualM), planned: kmLabel(plannedM) };
}

/** The days of the Sunday week starting `weekStart` with no planned session: the thin "מנוחה" rows. */
export function restDaysOf(weekStart: string, plannedDates: string[]): Array<{ date: string; rest: true }> {
  const planned = new Set(plannedDates);
  if (!planned.size) return [];
  return Array.from({ length: 7 }, (_, i) => addDaysToDateStr(weekStart, i))
    .filter(d => !planned.has(d))
    .map(date => ({ date, rest: true as const }));
}

// ── The month (screen 3) ───────────────────────────────────────────────────────────────

/** `null`: nothing planned that day. */
export type DayColor = ComplianceColor | null;

export interface MonthDay {
  date: string;
  color: DayColor;
  /** The characterization's target race is on this day. */
  race: boolean;
  today: boolean;
  /** Kilometres run that day, planned or not, for the summary. */
  km: number;
  /** Nothing was planned that day and there was a run: drawn, with no grade. Only when it is so. */
  ran?: true;
}

export interface MonthSummary {
  /** Days with a session run (green, yellow or orange). */
  done: number;
  /** Days that had a session up to today: done + missed. Today counts once it is run. */
  planned: number;
  km: number;
  onPlan: number;
  bitOff: number;
  farOff: number;
  missed: number;
}

const WORST_DONE: ComplianceColor[] = ['orange', 'yellow', 'green'];

/**
 * One day, one colour. A day with two sessions is graded by what was run: the worst of
 * its run sessions (a long run on plan and an evening jog cut short reads "a bit off");
 * a day with none run is missed once it has passed, else still planned.
 */
export function dayColor(colors: ComplianceColor[]): DayColor {
  if (!colors.length) return null;
  const done = colors.filter(isDone);
  if (done.length) return WORST_DONE.find(c => done.includes(c)) ?? 'green';
  return colors.includes('red') ? 'red' : 'grey';
}

/** Every date of `month` (YYYY-MM), first to last. */
export function monthDates(month: string): string[] {
  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}

/** The Sunday-first grid's leading blanks: how many days of the previous month the first row shows. */
export function leadingDays(month: string): number {
  return new Date(`${month}-01T12:00:00Z`).getUTCDay();
}

/**
 * The month's days with their colours, from the graded sessions of the weeks it touches.
 * A day after today never shows a done or missed colour (it cannot have one); a past day
 * with only grey sessions cannot occur (complianceOf turns them red).
 */
export function monthDays(input: {
  month: string;
  today: string;
  sessions: Array<{ date: string; color: ComplianceColor; actualM: number | null; excuse?: RowExcuse }>;
  /** Runs no session claimed: their km count, the day's colour does not change. */
  unplanned?: Array<{ date: string; distanceM: number }>;
  raceDate?: string | null;
}): MonthDay[] {
  const extraM = new Map<string, number>();
  for (const r of input.unplanned ?? []) extraM.set(r.date, (extraM.get(r.date) ?? 0) + r.distanceM);
  const byDate = new Map<string, Array<{ color: ComplianceColor; actualM: number | null }>>();
  for (const s of input.sessions) {
    // A day before the trainee joined is not a day of their plan: left uncoloured.
    if (s.excuse === 'beforeJoin') continue;
    const list = byDate.get(s.date) ?? [];
    list.push(s);
    byDate.set(s.date, list);
  }
  return monthDates(input.month).map((date) => {
    const list = byDate.get(date) ?? [];
    const color = dayColor(list.map(s => s.color));
    const km = list.filter(s => isDone(s.color)).reduce((sum, s) => sum + (s.actualM ?? 0), extraM.get(date) ?? 0) / 1000;
    return { date, color, race: !!input.raceDate && input.raceDate === date, today: date === input.today, km, ...(!color && extraM.has(date) ? { ran: true as const } : {}) };
  });
}

/**
 * The line under the grid, counted from the grid itself, so it can only say what the
 * grid shows (`others`: the days' other workouts that are counted, each one more; the km are the month's, with the runs that were not planned): "9 מתוך 10 אימונים · 127 ק״מ · 7 לפי התוכנית, 2 קצת שונה, 1 לא בוצע".
 */
export function monthSummary(days: MonthDay[], others: Array<Pick<MonthOther, 'color'>> = []): MonthSummary {
  const out: MonthSummary = { done: 0, planned: 0, km: 0, onPlan: 0, bitOff: 0, farOff: 0, missed: 0 };
  let km = 0;
  for (const d of days) km += d.km;
  for (const d of [...days, ...others]) {
    if (!d.color || d.color === 'grey') continue;
    out.planned += 1;
    if (d.color === 'red') { out.missed += 1; continue; }
    out.done += 1;
    if (d.color === 'green') out.onPlan += 1;
    else if (d.color === 'yellow') out.bitOff += 1;
    else out.farOff += 1;
  }
  out.km = Math.round(km);
  return out;
}

/** A day's other workout in the month. `notJudged`: the day's run may have been both, so it is neither done nor missed. */
export interface MonthOther { date: string; name: string; color: ComplianceColor; optional?: true; notJudged?: true }

/** GET /api/academy/month's answer. */
export interface MonthBoardPayload {
  month: string;
  today: string;
  days: Array<Pick<MonthDay, 'date' | 'color' | 'race' | 'today' | 'ran'> & { /** The day's own workout: its run is matched to neither of the day's two. */ notJudged?: true; /** The day's other workouts; the day's own colour stays its row's. */ sameDay?: Array<Omit<MonthOther, 'date'>> }>;
  summary: MonthSummary;
}

export type SummaryPartKey = 'onPlan' | 'bitOff' | 'farOff' | 'missed';

/** The sentence's tail in order, only the parts that are not zero ("7 לפי התוכנית, 2 קצת שונה, 1 לא בוצע"). */
export function summaryParts(s: MonthSummary): Array<{ key: SummaryPartKey; n: number }> {
  return (['onPlan', 'bitOff', 'farOff', 'missed'] as const)
    .map(key => ({ key, n: s[key] }))
    .filter(p => p.n > 0);
}

/** The current month of `today`, and its neighbours: `2026-10` ± n. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
