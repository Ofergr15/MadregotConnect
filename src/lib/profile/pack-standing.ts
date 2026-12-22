import { sameClock } from '@/lib/activity-dedup';
import { activityLocalDateStr, activityWeekStart } from '@/lib/utils';
import { hidesPace } from '@/lib/records/board';
import { isRunActivityType, UNMEASURED_RUN_TYPES } from '@/lib/prs/pr-buckets';

// ── Profile v5, דבוקה: my place in my own pack, and the pack's easy-pace strip ───────────
//
// Owner, 19.12 11:42 / 12:11 (CLAUDE.md "Recorded exposure change, 2026-12-19"): same pack as
// the viewer only; anyone who hides pace (`athletes.default_hidden_fields` ∋ 'pace') is out of
// both, for every viewer but themself; the ranking returns the viewer's own place plus counts
// (leader, median, members, gaps), never a named teammate value or pace; the leader's km is a
// number, with a name only when the leader shows on the boards (not `leaderboard_opt_out`);
// the strip is unnamed dots. Pure: the route (lib/profile/pack-standing-server.ts) feeds it.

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
  name: string | null;
  defaultHiddenFields: unknown;
  leaderboardOptOut: boolean;
}
export interface PackRun {
  id: string;
  athleteId: string;
  startTime: string;
  activityType: string | null;
  distance: number;
  duration: number;
  /** The share sheet hid this run's pace (feed_items payload.hiddenFields). */
  paceHidden?: boolean;
  /** The plan workout it was matched to was a quality / long / progressive session. */
  notEasy?: boolean;
}

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The period's activity weeks (Monday) ending in the week of `today`, and the same span before it. */
export function packWindow(today: string, period: PackPeriod) {
  const n = PACK_PERIOD_WEEKS[period];
  const thisMonday = activityWeekStart(`${today}T12:00:00+00:00`);
  const from = addDays(thisMonday, -7 * (n - 1));
  return { from, to: today, previousFrom: addDays(from, -7 * n), previousTo: addDays(from, -1), weeks: n };
}

/** "23.11-16.12" and the first and last week's Monday as "23.11" / "14.12". */
export function packWindowLabels(w: ReturnType<typeof packWindow>): { rangeLabel: string; weekTicks: string[] } {
  const dm = (d: string) => `${Number(d.slice(8, 10))}.${d.slice(5, 7)}`;
  const lastMonday = addDays(w.from, 7 * (w.weeks - 1));
  return { rangeLabel: `${dm(w.from)}-${dm(w.to)}`, weekTicks: w.weeks > 1 ? [dm(w.from), dm(lastMonday)] : [dm(w.from)] };
}

/** One row per physical run (a Garmin run auto-exported to Strava is stored twice): the longer copy. */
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
const shortName = (name: string | null) => {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  return parts.length > 1 ? `${parts[0]} ${parts[1][0]}` : parts[0];
};

/** Fewer counted members than this: no ranking. In a pack of two, "the leader" and "the median" are the other person. */
export const MIN_RANKED = 4;

export interface PackRank {
  members: number;
  me: { rank: number; value: number; previousRank: number | null; toNext: number | null; toBelow: number | null };
  /** The leader's value, a number only (the app decodes `leader` as one). */
  leader: number;
  /** The leader's short name, only when there is one leader and they show on the boards. */
  leaderName: string | null;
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
  // Several at the top: the name stays off unless every one of them shows on the boards — one
  // of them is it, and naming "the leader" would point at the others.
  const leaders = counted.filter((m) => now.get(m.id) === top);
  const named = leaders.length === 1 && !leaders[0].leaderboardOptOut ? shortName(leaders[0].name) : null;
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
    leaderName: named,
    median: median(values),
  };
}

// ── The easy-pace strip ─────────────────────────────────────────────────────

/** Fewer other members with an easy pace than this: no strip (a dot or two is a person). */
export const MIN_STRIP_DOTS = 3;
const MIN_EASY_RUN_M = 3000;
const PACE_FLOOR = 165; // 2:45/km: not a run
const PACE_CEIL = 540; // 9:00/km: a walk

export interface PackEasyPace {
  dots: number[];
  min: number | null;
  max: number | null;
  median: number | null;
  me: number | null;
  fasterCount: number | null;
}

/**
 * A member's easy pace: total time ÷ distance over their easy runs in the window — outdoor runs
 * of 3 km or more, not matched to a quality / long / progressive workout, at a running pace, and
 * never a run whose pace the runner hid. Null below two such runs.
 */
export function easyPaceOf(runs: PackRun[]): number | null {
  const easy = runs.filter((r) => !r.paceHidden && !r.notEasy && r.distance >= MIN_EASY_RUN_M && r.duration > 0
    && !(r.activityType && UNMEASURED_RUN_TYPES.includes(r.activityType))
    && r.duration / (r.distance / 1000) >= PACE_FLOOR && r.duration / (r.distance / 1000) <= PACE_CEIL);
  if (easy.length < 2) return null;
  const m = easy.reduce((a, r) => a + r.distance, 0);
  const s = easy.reduce((a, r) => a + r.duration, 0);
  return Math.round((s / m) * 1000);
}

export function packEasyPace(opts: {
  viewerId: string;
  members: PackMember[];
  runs: PackRun[];
  window: ReturnType<typeof packWindow>;
}): PackEasyPace {
  const counted = countedMembers(opts.members, opts.viewerId);
  const runs = onePerRun(opts.runs.filter((r) => isRunActivityType(r.activityType) && inRange(r, opts.window.from, opts.window.to)));
  const paceOf = (id: string) => easyPaceOf(runs.filter((r) => r.athleteId === id));
  const me = paceOf(opts.viewerId);
  const others = counted.filter((m) => m.id !== opts.viewerId).map((m) => paceOf(m.id)).filter((p): p is number => p != null);
  if (others.length < MIN_STRIP_DOTS) return { dots: [], min: null, max: null, median: null, me, fasterCount: null };
  const all = me != null ? [...others, me] : others;
  return {
    // Sorted, so the order says nothing about who is who.
    dots: [...others].sort((a, b) => a - b),
    min: Math.min(...all),
    max: Math.max(...all),
    median: median(all),
    me,
    fasterCount: me != null ? others.filter((p) => p < me).length : null,
  };
}
