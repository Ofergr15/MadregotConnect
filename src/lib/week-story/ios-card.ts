// The weekly summary as ONE read for the iOS card (task 222): km, runs, vs plan, best of the week
// and the group comparison, on the ACTIVITY week (Monday–Sunday) — the same week as the summary
// (summary.ts, + best from #258) and the comparison (compare.ts, #293). This file only reshapes
// those two into a flat, versioned contract; it computes nothing new, so the card can never
// disagree with the summary or the comparison it is built from.
//
// The shape is pinned by src/__tests__/weekCardContract.test.ts and docs/contracts/week-card.md.
// Adding a field is fine (bump nothing, extend the test); renaming, removing or changing a
// field's type is a breaking change for shipped app builds: bump WEEK_CARD_VERSION instead.
import type { WeekSummary, WeekBest } from './summary';
import type { WeekCompare } from './compare';

export const WEEK_CARD_VERSION = 1;

export interface WeekCard {
  v: number;
  /** Monday, YYYY-MM-DD; Sunday when the request sent `week=plan`. */
  weekStart: string;
  /** The Sunday that closes it (Saturday with `week=plan`). */
  weekEnd: string;
  km: number;
  runs: number;
  /** Moving time over the week's runs, seconds. */
  seconds: number;
  /** Average pace, seconds per km, or null. */
  paceSeconds: number | null;
  /** km per day from `weekStart` (7 entries): MONDAY first, Sunday first with `week=plan`. */
  dayKm: number[];
  lastWeekKm: number | null;
  /** Null when no plan was published for the plan week containing this Monday (this same week with `week=plan`). */
  vsPlan: {
    /** The plan week (Sunday) the share is read against. */
    planWeek: string;
    /** km run on the plan week's days / planned km, capped at 1.5. */
    share: number;
    sessionsDone: number | null;
    sessionsPlanned: number | null;
    /** Planned days with no run: 0 = Sunday. */
    missed: Array<{ dayOfWeek: number; plannedKm: number }>;
    /** The two sides of `share`, on the plan week's days (Sunday–Saturday, so `ranKm` can differ from `km`). Both null when the plan names no distances. */
    plannedKm: number | null;
    ranKm: number | null;
  } | null;
  best: WeekBest;
  /** The caller's group, only aggregates of others. Null without a group or under 4 runners. */
  group: {
    groupId: string;
    name: string;
    runners: number;
    avgKm: number;
    medianKm: number;
    myKm: number;
    myRank: number | null;
    vsAvgPct: number | null;
  } | null;
  /** This week against the mean of the four before. */
  trend: { avg4Km: number | null; deltaPct: number | null; direction: 'up' | 'down' | 'steady' | null };
  /** `biggestInWeeks`: N when the biggest week in N weeks, else 0 (additive; `text` unchanged). */
  highlight: { kind: string; text: string; biggestInWeeks: number };
}

export function buildWeekCard(summary: WeekSummary, compare: WeekCompare | null): WeekCard {
  const n = summary.numbers;
  const g = compare?.group ?? null;
  return {
    v: WEEK_CARD_VERSION,
    weekStart: summary.window.weekStart,
    weekEnd: summary.window.weekEnd,
    km: n.km,
    runs: n.runs,
    seconds: n.seconds,
    paceSeconds: summary.paceSeconds,
    dayKm: [...summary.dayKm],
    lastWeekKm: n.lastWeekKm,
    vsPlan: n.planShare == null ? null : {
      planWeek: summary.planWeek,
      share: n.planShare,
      sessionsDone: n.sessionsDone,
      sessionsPlanned: n.sessionsPlanned,
      missed: summary.missed.map((m) => ({ dayOfWeek: m.dayOfWeek, plannedKm: m.plannedKm })),
      plannedKm: summary.planKm?.planned ?? null,
      ranKm: summary.planKm?.ran ?? null,
    },
    best: {
      longestRun: summary.best.longestRun,
      fastestKm: summary.best.fastestKm,
      dayStreak: summary.best.dayStreak,
      weekStreak: summary.best.weekStreak,
    },
    group: g ? {
      groupId: g.groupId, name: g.name, runners: g.runners, avgKm: g.avgKm, medianKm: g.medianKm,
      myKm: g.myKm, myRank: g.myRank, vsAvgPct: g.vsAvgPct,
    } : null,
    trend: compare
      ? { avg4Km: compare.trend.avg4Km, deltaPct: compare.trend.deltaPct, direction: compare.trend.direction }
      : { avg4Km: null, deltaPct: null, direction: null },
    highlight: { kind: summary.highlight.kind, text: summary.highlight.text, biggestInWeeks: summary.highlight.biggestInWeeks },
  };
}
