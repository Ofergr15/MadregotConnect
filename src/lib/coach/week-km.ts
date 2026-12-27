/**
 * Per-runner planned km vs done km, week by week (TP-VS-MADREGOT §2 rank 8).
 *
 * One anchor: the PLAN week, Sunday–Saturday, the week the coach writes. The numbers are
 * the roster's own rule (roster-server.ts), so this week's row equals the roster's
 * `weekTarget` / `toDateTarget` / `planKm` for the same runner:
 *
 *  - planned:       the prescribed sessions' distance midpoints (optional sessions and days
 *                   before the runner joined left out);
 *  - plannedToDate: the same, up to today (equals `planned` for a closed week);
 *  - done:          every activity of the plan week up to today with distance and time;
 *  - runKm:         only when asked (`week=plan`): the runs in `done`, no rides — the roster's `kmWeekPlan`.
 *
 * The roster's Monday `kmWeek` (fetchWeeklyVolume) is a different week and is not mixed in.
 */

import { breakDays } from '@/lib/athletes/away';
import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday, planWeekStartOf, shiftWeekStart } from '@/lib/utils';
import type { ActualActivity, PlannedWorkout } from '@/lib/academy/adherence';
import { plannedEndsMetres } from '@/lib/academy/planned-ends';
import { loadGradedWeeks } from './graded-weeks-server';
import type { Availability } from './attention';
import { isKmRun } from './roster-server';

type Db = ReturnType<typeof createServerClient>;

export const WEEK_KM_DEFAULT_WEEKS = 4;
export const WEEK_KM_MAX_WEEKS = 12;

export interface WeekKm {
  week: string;
  planned: number;
  plannedToDate: number;
  /** The low and high ends of the two: apart only when a session was written as a range. */
  plannedMin: number;
  plannedMax: number;
  plannedToDateMin: number;
  plannedToDateMax: number;
  done: number;
  /** Only with `runKm: true`: the runs in `done`. `pct` stays on `done`. */
  runKm?: number;
  /** done ÷ planned as a whole percent; null when nothing was planned, or when their pack's paces are not known. */
  pct: number | null;
}

export interface WeekKmRunner {
  id: string;
  name: string;
  squad: number | null;
  pack: string | null;
  groupId: string | null;
  availability: Availability;
  availabilityFrom?: string;
  availabilityUntil?: string | null;
  /** Oldest first, one per week in `meta.weeks`. */
  weeks: WeekKm[];
}

export interface WeekKmPayload {
  meta: { today: string; anchor: 'plan-week'; weeks: string[] };
  runners: WeekKmRunner[];
}

const r1 = (km: number) => Math.round(km * 10) / 10;
const midKm = (p: PlannedWorkout) => (p.distanceMin + p.distanceMax) / 2000;

/** One plan week's numbers (pure). */
export function weekKm(week: string, today: string, planned: PlannedWorkout[], runs: ActualActivity[], withRunKm = false): WeekKm {
  const prescribed = planned.filter((p) => !p.optional);
  const end = addDaysToDateStr(week, 6);
  const ends = plannedEndsMetres(prescribed);
  const toDate = plannedEndsMetres(prescribed.filter((p) => p.date <= today));
  const plannedKm = r1(prescribed.reduce((t, p) => t + midKm(p), 0));
  const counted = runs.filter((x) => x.date >= week && x.date <= end && x.date <= today && x.distance > 0 && x.duration > 0);
  const kmOf = (list: ActualActivity[]) => r1(list.reduce((t, x) => t + x.distance, 0) / 1000);
  const done = kmOf(counted);
  return {
    week,
    planned: plannedKm,
    plannedToDate: r1(prescribed.filter((p) => p.date <= today).reduce((t, p) => t + midKm(p), 0)),
    plannedMin: r1(ends.min / 1000),
    plannedMax: r1(ends.max / 1000),
    plannedToDateMin: r1(toDate.min / 1000),
    plannedToDateMax: r1(toDate.max / 1000),
    done,
    ...(withRunKm ? { runKm: kmOf(counted.filter(isKmRun)) } : {}),
    pct: plannedKm > 0 ? Math.round((done / plannedKm) * 100) : null,
  };
}

export async function computeWeekKm(
  db: Db,
  opts: { scope: Set<string> | null; weeks?: number; groupId?: string | null; now?: Date; runKm?: boolean },
): Promise<WeekKmPayload> {
  const today = israelToday(opts.now);
  const n = Math.min(WEEK_KM_MAX_WEEKS, Math.max(1, opts.weeks ?? WEEK_KM_DEFAULT_WEEKS));
  const current = planWeekStartOf(today);
  const weeks = Array.from({ length: n }, (_, i) => shiftWeekStart(current, i - (n - 1)));
  const graded = await loadGradedWeeks(db, { weeks, runsTo: today, scope: opts.scope, groupId: opts.groupId });
  const runners = graded.map((r) => ({
    id: r.id,
    name: r.name,
    squad: r.squad,
    pack: r.pack,
    groupId: r.groupId,
    availability: r.availability,
    ...breakDays(r.break),
    weeks: r.weeks.map((g) => ({ ...weekKm(g.week, today, g.planned, r.runs, opts.runKm), ...(g.noKmShare ? { pct: null } : {}) })),
  }));
  runners.sort((a, b) => (a.squad ?? 99) - (b.squad ?? 99) || a.name.localeCompare(b.name, 'he'));
  return { meta: { today, anchor: 'plan-week', weeks }, runners };
}
