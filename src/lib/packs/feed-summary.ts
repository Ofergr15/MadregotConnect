/**
 * Feed v5, pack first: the pure half of GET /api/packs/:id/feed-summary (contract
 * docs/contracts/feed-v5-pack.md; the reads are in ./feed-summary-server.ts).
 *
 * Nothing here defines "ran", "planned", "a run" or "a score" again: sessions and who did
 * them are `assessWeek` over `plannedForWeek` (the club summary's rule), a run is
 * `isRunType`, a score is the feed ring's (`loadFeedPlanVerdicts`), the week is the plan
 * week (Sunday to Saturday, Israel).
 *
 * ── Why the averages move in steps ───────────────────────────────────────────
 * A minimum group size alone does not protect anyone here: read the average before and
 * after one runner's sync, or Tuesday's against Monday's, and the difference IS that
 * runner's score. So a pace- or km-derived number is only ever published at a CUT: a
 * closed day (never today) by which at least K different people added something since the
 * previous cut. Between cuts the last published number stands and `through` says which day
 * it covers. Any two published numbers therefore differ by K or more people, whichever two
 * a caller subtracts (day against day, this week against last, the trend, a later poll).
 * Head counts (who ran today, attendance) are not stepped: they carry no value of anyone.
 */

/** Members in the pack, and people behind a number, below which there is no average, trend point or km. */
export const PACK_SUMMARY_MIN = 4;
/** People behind the histogram, below which there is none. */
export const HISTOGRAM_MIN = 8;
/** Plan weeks in the trend, the requested week last. */
export const TREND_WEEKS = 6;

/**
 * "כולם": may a member read the summary of a pack that is not theirs? The owner has not
 * answered yet (22.12); shown by default, and this one constant takes it away.
 */
export const OTHER_PACKS_VISIBLE_TO_MEMBERS: boolean = true;

/**
 * May this caller read this pack? Staff any, a member their own, another pack only through
 * the constant above. A youth caller never: the club's packs are not their world.
 */
export function mayReadPackSummary(
  c: { isStaff: boolean; inPack: boolean; isYouth: boolean },
  otherPacks: boolean = OTHER_PACKS_VISIBLE_TO_MEMBERS,
): boolean {
  if (c.isStaff) return true;
  if (c.isYouth) return false;
  return c.inPack || otherPacks;
}

export type AbsentReason = 'too_few' | 'no_plan' | 'hidden' | 'not_read';
/** A block of the answer: a value, or why there is none. Never a zero standing in for "unknown". */
export type Block<T> = { reason: null; value: T } | { reason: AbsentReason; value: null };
export const some = <T>(value: T): Block<T> => ({ reason: null, value });
export const none = (reason: AbsentReason): { reason: AbsentReason; value: null } => ({ reason, value: null });

// ── Cuts ─────────────────────────────────────────────────────────────────────

/** One person's additions on one day: scores (accuracy) or metres and runs (km). */
export interface Contribution<V> { who: string; date: string; value: V }

export interface Cuts {
  /**
   * day → the cut in force that day, for the days on which NOTHING is held back: the number
   * "through" such a day is exactly a published one. A day with 1..K-1 people waiting is absent.
   */
  settled: Map<string, string>;
  /** The newest settled day; null = nothing was ever published in this week. */
  through: string | null;
}

/** `days` = the week's CLOSED days, ascending. */
export function cutsOf(contributions: Array<Contribution<unknown>>, days: string[], k: number): Cuts {
  const settled = new Map<string, string>();
  const waiting = new Set<string>();
  let cut: string | null = null;
  let through: string | null = null;
  for (const day of days) {
    for (const c of contributions) if (c.date === day) waiting.add(c.who);
    if (waiting.size >= k) { cut = day; waiting.clear(); }
    if (cut && waiting.size === 0) { settled.set(day, cut); through = day; }
  }
  return { settled, through };
}

/**
 * The newest day of the week settled in BOTH weeks (by weekday index), so "the same point
 * last week" compares two published numbers. Null when there is none.
 */
export function commonPoint(now: Cuts, daysNow: string[], before: Cuts, daysBefore: string[]): number | null {
  for (let i = daysNow.length - 1; i >= 0; i--) {
    if (now.settled.has(daysNow[i]) && before.settled.has(daysBefore[i])) return i;
  }
  return null;
}

// ── Accuracy ─────────────────────────────────────────────────────────────────

const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;

/** Each person's own average over their scores through `day`: one person, one vote. */
export function personMeans(scores: Array<Contribution<number>>, day: string): number[] {
  const by = new Map<string, number[]>();
  for (const c of scores) if (c.date <= day) by.set(c.who, [...(by.get(c.who) ?? []), c.value]);
  return [...by.values()].map(mean);
}

const averageThrough = (scores: Array<Contribution<number>>, day: string) => Math.round(mean(personMeans(scores, day)));

export interface Change { points: number; through: string }
export interface Accuracy { pct: number; through: string; change: Block<Change> }

export interface WeekScores { days: string[]; scores: Array<Contribution<number>>; hasPlan: boolean }

const missing = (w: { hasPlan: boolean }) => none(w.hasPlan ? 'too_few' : 'no_plan');

export function accuracyBlock(now: WeekScores, before: WeekScores, k = PACK_SUMMARY_MIN): Block<Accuracy> {
  const a = cutsOf(now.scores, now.days, k);
  if (!a.through) return missing(now);
  const b = cutsOf(before.scores, before.days, k);
  const i = commonPoint(a, now.days, b, before.days);
  return some({
    pct: averageThrough(now.scores, a.through),
    through: a.through,
    change: i == null ? (b.through ? none('too_few') : missing(before)) : some({
      points: averageThrough(now.scores, now.days[i]) - averageThrough(before.scores, before.days[i]),
      through: now.days[i],
    }),
  });
}

export interface TrendPoint { weekStart: string; pct: number | null; reason: AbsentReason | null }

export function trendBlock(weeks: Array<WeekScores & { weekStart: string }>, k = PACK_SUMMARY_MIN): Block<{ points: TrendPoint[] }> {
  const points = weeks.map((w): TrendPoint => {
    const { through } = cutsOf(w.scores, w.days, k);
    return through
      ? { weekStart: w.weekStart, pct: averageThrough(w.scores, through), reason: null }
      : { weekStart: w.weekStart, pct: null, reason: missing(w).reason };
  });
  if (points.some((p) => p.pct != null)) return some({ points });
  return none(weeks.some((w) => w.hasPlan) ? 'too_few' : 'no_plan');
}

/** Percent bands, lower edge in, upper edge out (the last one closed). */
export const BANDS = [{ from: 0, to: 60 }, { from: 60, to: 70 }, { from: 70, to: 80 }, { from: 80, to: 90 }, { from: 90, to: 100 }] as const;

export interface Histogram { through: string; bands: Array<{ from: number; to: number; count: number }> }

/** Its own, wider cuts: two histograms a caller can compare differ by HISTOGRAM_MIN people or more. */
export function histogramBlock(now: WeekScores, k = HISTOGRAM_MIN): Block<Histogram> {
  const { through } = cutsOf(now.scores, now.days, k);
  if (!through) return missing(now);
  const pcts = personMeans(now.scores, through).map(Math.round);
  return some({
    through,
    bands: BANDS.map(({ from, to }) => ({ from, to, count: pcts.filter((p) => p >= from && (p < to || to === 100)).length })),
  });
}

// ── Km and runs ──────────────────────────────────────────────────────────────

export interface Volume { km: number; runs: number; through: string; change: Block<{ km: number; runs: number; through: string }> }
/** `value` = one run's metres. */
export interface WeekRuns { days: string[]; runs: Array<Contribution<number>> }

function volumeThrough(w: WeekRuns, day: string) {
  const rs = w.runs.filter((r) => r.date <= day);
  return { km: Math.round(rs.reduce((s, r) => s + r.value, 0) / 1000), runs: rs.length };
}

export function volumeBlock(now: WeekRuns, before: WeekRuns, k = PACK_SUMMARY_MIN): Block<Volume> {
  const a = cutsOf(now.runs, now.days, k);
  if (!a.through) return none('too_few');
  const b = cutsOf(before.runs, before.days, k);
  const i = commonPoint(a, now.days, b, before.days);
  let change: Volume['change'] = none('too_few');
  if (i != null) {
    const x = volumeThrough(now, now.days[i]);
    const y = volumeThrough(before, before.days[i]);
    change = some({ km: x.km - y.km, runs: x.runs - y.runs, through: now.days[i] });
  }
  return some({ ...volumeThrough(now, a.through), through: a.through, change });
}

// ── Attendance (head counts, live) ───────────────────────────────────────────

export interface AttendanceTally { ran: number; due: number }
export interface Attendance { ran: number; due: number; pct: number | null; change: Block<{ ran: number; points: number | null }> }

const pctOf = (t: AttendanceTally) => (t.due > 0 ? Math.round((100 * t.ran) / t.due) : null);

/** null tally = that week has no plan. */
export function attendanceBlock(now: AttendanceTally | null, before: AttendanceTally | null): Block<Attendance> {
  if (!now) return none('no_plan');
  const pct = pctOf(now);
  const was = before && pctOf(before);
  return some({
    ...now, pct,
    change: before ? some({ ran: now.ran - before.ran, points: pct != null && was != null ? pct - was : null }) : none('no_plan'),
  });
}

// ── The answer ───────────────────────────────────────────────────────────────

export interface SummaryWorkout { title: string | null; type: string | null; optional: boolean; plannedKm: number | null; paceSec: number | null }
export interface SummaryDay {
  date: string;
  dayOfWeek: number;
  status: 'past' | 'today' | 'future';
  /** Null = no session that day; when `planReason` is set, the plan itself is what is missing. */
  workout: SummaryWorkout | null;
  /** Null on a day that has not come yet. */
  ran: Block<{ count: number; of: number }> | null;
}

export interface PackFeedSummary {
  packId: string;
  name: string;
  /** 1 | 2 | 3, null for a pack outside the three. */
  packNumber: number | null;
  week: string;
  today: string;
  members: number;
  planReason: 'no_plan' | 'not_read' | null;
  days: SummaryDay[];
  attendance: Block<Attendance>;
  accuracy: Block<Accuracy>;
  trend: Block<{ points: TrendPoint[] }>;
  volume: Block<Volume>;
  histogram: Block<Histogram>;
  /** The caller's own accuracy, on their own pack only; null on another pack. */
  mine: Block<{ pct: number; sessions: number }> | null;
}

/** Did any part of the answer fail to load? Such an answer is not cached. */
export function isPartial(s: PackFeedSummary): boolean {
  return s.planReason === 'not_read'
    || [s.attendance, s.accuracy, s.trend, s.volume, s.histogram, s.mine, ...s.days.map((d) => d.ran)].some((b) => b?.reason === 'not_read');
}
