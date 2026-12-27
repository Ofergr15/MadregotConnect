/**
 * The runner's own month, as data for a story (W2). Data only: the story's drawing does not exist yet, and nothing shows this.
 *
 * Every slide of a story is a picture that leaves the club, so what the runner hid is not in the data at all
 * (`hidden`, lib/share/mask-server.ts): with the pace hidden there is no time beside a distance, no pace and no record's
 * time, as in lib/share/mask.ts. Heart rate, calories, places and routes are never in it, and nobody else's numbers are.
 *
 * The month is the calendar month; its weeks are Sunday to Saturday, cut to the month's days. A run's day is the runner's own
 * clock (start_time holds it as written).
 */
import type { MaskedStat } from '@/lib/activities/hidden-stats';
import { monthBefore, monthParts, monthWindow } from '@/lib/coach/month-summary';
import { addDaysToDateStr } from '@/lib/utils';

/** Months read before the story's own, for `biggestInMonths`. */
export const MONTHS_BACK = 12;

/** Runs only, copies already dropped. Metres, seconds. */
export interface MonthStoryRun { id: string; date: string; distance: number; duration: number; elevation: number | null }

export interface MonthStory {
  month: string;
  from: string;
  /** The last day counted. */
  through: string;
  /** false = the month is still going. */
  complete: boolean;
  /** What the runner hides on pictures; the fields it takes are already null. */
  hidden: MaskedStat[];
  km: number;
  runs: number;
  /** Days with a run, out of `daysInMonth` so far. */
  activeDays: number;
  daysCounted: number;
  /** Whole seconds of all the runs; null = pace hidden. */
  seconds: number | null;
  /** Seconds per km over the month; null = pace hidden. */
  paceSeconds: number | null;
  /** Metres climbed; null = no run has it. */
  climbM: number | null;
  longest: { date: string; km: number; seconds: number | null };
  /** The most days in a row with a run, inside the month. */
  streakDays: number;
  /** One per day so far, from the 1st. */
  days: Array<{ date: string; km: number }>;
  weeks: Array<{ from: string; to: string; km: number; runs: number }>;
  /** Runs by day of the week, Sunday first, and the one with the most (null = a tie). */
  byDay: number[];
  topDay: number | null;
  /** The same days of the month before; null = no run in them. */
  previous: { month: string; through: string; km: number; runs: number } | null;
  /** The biggest month in this many, itself included; 0 = not the biggest of two, or the month is not over. */
  biggestInMonths: number;
  /** The records of the month's runs; [] = none, null = not read, and then nothing is said of them. */
  records: Array<{ label: string; seconds: number | null }> | null;
  /** Sessions asked for and done so far; null = no plan, or not read. */
  plan: { done: number; planned: number } | null;
}

const km1 = (m: number) => Math.round(m / 100) / 10;
const sum = (runs: MonthStoryRun[], of: (r: MonthStoryRun) => number) => runs.reduce((t, r) => t + of(r), 0);

/** One "new record" notification. `sentAt` = when it went out, UTC. */
export interface SentRecord { bucket: string; label: string; seconds: number | null; activityId: string | null; sentAt: string }

/**
 * The records of one month, one per distance, the last one said. A record is of its run's month, whenever it was said; one whose run is
 * not among `runDates` is of the day it was said, and the night until 06:00 is the day before's. So each is of one month only. Pure.
 */
export function recordsOfMonth(sent: SentRecord[], runDates: ReadonlyMap<string, string>, month: string): Array<{ label: string; seconds: number | null }> {
  const seen = new Set<string>();
  const out: Array<{ label: string; seconds: number | null }> = [];
  for (const r of [...sent].sort((a, b) => b.sentAt.localeCompare(a.sentAt))) {
    const said = new Date(Date.parse(r.sentAt) - 6 * 3_600_000).toISOString().slice(0, 10);
    const date = (r.activityId && runDates.get(r.activityId)) || said;
    if (!date.startsWith(month) || seen.has(r.bucket)) continue;
    seen.add(r.bucket);
    out.push({ label: r.label, seconds: r.seconds });
  }
  return out;
}

/** null = not one run in the month. `runs` may hold any dates. Pure. */
export function buildMonthStory(o: {
  runs: MonthStoryRun[];
  month: string;
  today: string;
  hidden: Iterable<MaskedStat>;
  records: Array<{ label: string; seconds: number | null }> | null;
  plan?: { done: number; planned: number } | null;
}): MonthStory | null {
  const w = monthWindow(o.month, o.today);
  const runs = o.runs.filter((r) => r.distance > 0);
  const inside = (from: string, to: string) => runs.filter((r) => r.date >= from && r.date <= to);
  const mine = inside(w.from, w.through);
  if (!mine.length) return null;
  const hidden = [...new Set(o.hidden)];
  const pace = hidden.includes('pace');

  const metres = sum(mine, (r) => r.distance);
  const seconds = Math.round(sum(mine, (r) => r.duration));
  const days: MonthStory['days'] = [];
  for (let d = w.from; d <= w.through; d = addDaysToDateStr(d, 1)) days.push({ date: d, km: km1(sum(mine.filter((r) => r.date === d), (r) => r.distance)) });
  const ran = new Set(mine.map((r) => r.date));
  let streak = 0, streakDays = 0;
  for (const d of days) {
    streak = ran.has(d.date) ? streak + 1 : 0;
    streakDays = Math.max(streakDays, streak);
  }
  const byDay = [0, 0, 0, 0, 0, 0, 0];
  for (const r of mine) byDay[new Date(`${r.date}T12:00:00Z`).getUTCDay()] += 1;
  const most = Math.max(...byDay);
  const longest = mine.reduce((a, b) => (b.distance > a.distance || (b.distance === a.distance && b.date < a.date) ? b : a));
  const climbs = mine.filter((r) => r.elevation != null);
  const before = inside(w.previous.from, w.previous.through);

  // Months in a row before this one that are smaller. A month before their first run is not one of them.
  const first = runs.reduce((a, r) => (r.date < a ? r.date : a), mine[0].date).slice(0, 7);
  let biggest = 0;
  if (w.complete) {
    let m = monthBefore(w.month);
    for (let i = 0; i < MONTHS_BACK && m >= first && sum(runs.filter((r) => r.date.startsWith(m)), (r) => r.distance) < metres; i++) {
      biggest += 1;
      m = monthBefore(m);
    }
  }
  return {
    month: w.month, from: w.from, through: w.through, complete: w.complete, hidden,
    km: km1(metres), runs: mine.length, activeDays: ran.size, daysCounted: days.length,
    seconds: pace ? null : seconds,
    paceSeconds: pace || seconds <= 0 ? null : Math.round(seconds / (metres / 1000)),
    climbM: climbs.length ? Math.round(sum(climbs, (r) => r.elevation ?? 0)) : null,
    longest: { date: longest.date, km: km1(longest.distance), seconds: pace ? null : Math.round(longest.duration) },
    streakDays, days,
    weeks: monthParts(w).map((p) => {
      const list = inside(p.from, p.to);
      return { ...p, km: km1(sum(list, (r) => r.distance)), runs: list.length };
    }),
    byDay, topDay: byDay.filter((n) => n === most).length === 1 ? byDay.indexOf(most) : null,
    previous: before.length ? { month: w.previous.month, through: w.previous.through, km: km1(sum(before, (r) => r.distance)), runs: before.length } : null,
    biggestInMonths: biggest ? biggest + 1 : 0,
    records: o.records && o.records.map((r) => ({ label: r.label, seconds: pace ? null : r.seconds })),
    plan: o.plan && o.plan.planned > 0 ? { done: o.plan.done, planned: o.plan.planned } : null,
  };
}
