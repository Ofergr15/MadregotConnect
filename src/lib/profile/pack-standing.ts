import { sameClock } from '@/lib/activity-dedup';
import { activityLocalDateStr, activityWeekStart, MONDAY_WEEK, type WeekStartDay } from '@/lib/utils';
import { hidesPace } from '@/lib/records/board';
import { isRunActivityType } from '@/lib/prs/pr-buckets';

// ── Profile v5, דבוקה: my place in my own pack ───────────
//
// Owner, 19.12 11:42 / 12:11 (CLAUDE.md "Recorded exposure change, 2026-12-24"): same pack as
// the viewer only; anyone who hides pace (`athletes.default_hidden_fields` ∋ 'pace') is out of
// it, for every viewer but themself; the ranking returns the viewer's own place plus counts
// (leader, median, members, gaps), never a teammate's name, value or pace; the leader's km is a
// number and nobody is named. A teammate's "רק אני" run is not in it. The owner's answer of 25.12 is the
// own place only, so the pack's easy paces (PR 378's second route) are not here.
// Behind PACK_STANDING_FEATURE (off by default). Pure: the route (lib/profile/pack-standing-server.ts) feeds it.

export const PACK_STANDING_FEATURE = 'pack_standing' as const;

export type PackPeriod = 'week' | 'month' | 'quarter' | 'year';
export const PACK_PERIOD_WEEKS: Record<PackPeriod, number> = { week: 1, month: 4, quarter: 13, year: 52 };
export type PackMetric = 'km' | 'runs';

export function packPeriodParam(raw: string | null): PackPeriod {
  return raw === 'week' || raw === 'quarter' || raw === 'year' ? raw : 'month';
}
/** `attendance` is not served yet (see the route): null = 400. */
export function packMetricParam(raw: string | null): PackMetric | null {
  if (!raw || raw === 'km') return 'km';
  return raw === 'runs' ? 'runs' : null;
}

export interface PackMember {
  id: string;
  defaultHiddenFields: unknown;
}
export interface PackRun {
  id: string;
  athleteId: string;
  startTime: string;
  activityType: string | null;
  distance: number;
  duration: number;
}

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The period's activity weeks (Monday; Sunday with `week=plan`) ending in the week of `today`, and the same span before it. */
export function packWindow(today: string, period: PackPeriod, startDay: WeekStartDay = MONDAY_WEEK) {
  const n = PACK_PERIOD_WEEKS[period];
  const thisWeek = activityWeekStart(`${today}T12:00:00+00:00`, startDay);
  const from = addDays(thisWeek, -7 * (n - 1));
  return { from, to: today, previousFrom: addDays(from, -7 * n), previousTo: addDays(from, -1), weeks: n };
}

/** "23.11-16.12" and the first and last week's first day as "23.11" / "14.12". */
export function packWindowLabels(w: ReturnType<typeof packWindow>): { rangeLabel: string; weekTicks: string[] } {
  const dm = (d: string) => `${Number(d.slice(8, 10))}.${d.slice(5, 7)}`;
  const lastWeek = addDays(w.from, 7 * (w.weeks - 1));
  return { rangeLabel: `${dm(w.from)}-${dm(w.to)}`, weekTicks: w.weeks > 1 ? [dm(w.from), dm(lastWeek)] : [dm(w.from)] };
}

/**
 * One row per physical run (a Garmin run auto-exported to Strava is stored twice): the longer copy.
 */
export function onePerRun(runs: PackRun[]): PackRun[] {
  const out: PackRun[] = [];
  for (const r of [...runs].sort((a, b) => a.startTime.localeCompare(b.startTime))) {
    const t = Date.parse(r.startTime);
    const twin = out.findIndex((o) => o.athleteId === r.athleteId && sameClock(Date.parse(o.startTime), o.duration, t, r.duration));
    if (twin < 0) out.push(r);
    else if (r.distance > out[twin].distance) out[twin] = r;
  }
  return out;
}

/**
 * Without the teammates' runs marked "רק אני", and without a second stored copy of such a run (the
 * mark sits on one copy's card). The viewer's own runs all stay.
 */
export function withoutPrivateRuns(runs: PackRun[], privateIds: ReadonlySet<string>, viewerId: string): PackRun[] {
  const marked = runs.filter((r) => r.athleteId !== viewerId && privateIds.has(r.id));
  if (!marked.length) return runs;
  return runs.filter((r) => r.athleteId === viewerId || !marked.some((p) => p.id === r.id
    || (p.athleteId === r.athleteId && sameClock(Date.parse(p.startTime), p.duration, Date.parse(r.startTime), r.duration))));
}

/** The members who count for this viewer: everyone not hiding pace, and the viewer themself. */
export function countedMembers(members: PackMember[], viewerId: string): PackMember[] {
  return members.filter((m) => m.id === viewerId || !hidesPace(m.defaultHiddenFields));
}

/** A row with an unreadable start_time is in no window (it must not take the pack down). */
const inRange = (r: PackRun, from: string, to: string) => {
  let d: string;
  try { d = activityLocalDateStr(r.startTime); } catch { return false; }
  return d >= from && d <= to;
};
const valueOf = (runs: PackRun[], metric: PackMetric) =>
  metric === 'runs' ? runs.length : Math.round(runs.reduce((a, r) => a + r.distance, 0) / 100) / 10;

/** Competition ranking: ties share a place, the next place skips (3, 3, 5). */
function rankOf(values: number[], mine: number): number {
  return values.filter((v) => v > mine).length + 1;
}
function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round(((s[m - 1] + s[m]) / 2) * 10) / 10;
}
/** Fewer counted members than this: no ranking. In a pack of two, "the leader" and "the median" are the other person. */
export const MIN_RANKED = 4;

export interface PackRank {
  members: number;
  me: { rank: number; value: number; previousRank: number | null; toNext: number | null; toBelow: number | null };
  /** The leader's value, a number only (the app decodes `leader` as one). */
  leader: number;
  median: number | null;
}

export function packRank(opts: {
  viewerId: string;
  members: PackMember[];
  runs: PackRun[];
  metric: PackMetric;
  window: ReturnType<typeof packWindow>;
}): PackRank {
  const counted = countedMembers(opts.members, opts.viewerId);
  const runs = onePerRun(opts.runs.filter((r) => isRunActivityType(r.activityType) && r.distance > 0));
  const score = (from: string, to: string) => new Map(counted.map((m) => [m.id, valueOf(runs.filter((r) => r.athleteId === m.id && inRange(r, from, to)), opts.metric)]));
  const now = score(opts.window.from, opts.window.to);
  const before = score(opts.window.previousFrom, opts.window.previousTo);
  const values = [...now.values()];
  const mine = now.get(opts.viewerId) ?? 0;
  const above = values.filter((v) => v > mine);
  const below = values.filter((v) => v < mine);
  const top = Math.max(...values);
  const prevValues = [...before.values()];
  const prevMine = before.get(opts.viewerId) ?? 0;
  const round = (x: number) => Math.round(x * 10) / 10;
  return {
    members: counted.length,
    me: {
      rank: rankOf(values, mine),
      value: mine,
      previousRank: prevValues.some((v) => v > 0) ? rankOf(prevValues, prevMine) : null,
      toNext: above.length ? round(Math.min(...above) - mine) : null,
      toBelow: below.length ? round(mine - Math.max(...below)) : null,
    },
    leader: top,
    median: median(values),
  };
}
