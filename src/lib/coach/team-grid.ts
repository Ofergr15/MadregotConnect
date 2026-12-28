/**
 * The team compliance grid (TP-VS-MADREGOT §2 rank 1): every runner a staff member may
 * see × the last 7 and next 7 days, each cell coloured the way the trainee board colours
 * a session (`boardRow` → `complianceOf`: green, yellow, orange, red, grey), grouped by pack.
 *
 *  - a planned day carries the colour, the caret and actual ÷ planned on the measure the
 *    plan was written in;
 *  - run with no distance on file (a treadmill), against a session in km: done, with nothing to measure. Green, no
 *    percent, as an open session. Only here: the scores and the trainee's own screens still read it as 0 km;
 *  - an optional session ("ערב - אופציה") is grey when not run, coloured when run;
 *  - a day with activity and no session is `unplanned` (km only, no colour; `doneKm` counts rides, `runKm` does not);
 *  - a day with neither is `rest`.
 *
 * A run in a week with no grade (`noGrade`) is grey too, with its km; a missed day stays red.
 * Today is grey until it is run, the days after it always grey (complianceOf).
 * The grading is `loadGradedWeeks` — the roster's reads and `assessWeek` — so a day
 * cannot be green here and missed on the roster strip.
 */

import { breakDays } from '@/lib/athletes/away';
import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import type { ActualActivity, WorkoutAdherence } from '@/lib/academy/adherence';
import { boardRow } from '@/lib/academy/board';
import type { OtherRow } from '@/lib/academy/same-day';
import type { Compliance, ComplianceColor } from '@/lib/academy/compliance';
import { loadGradedWeeks, type GradedRunner } from './graded-weeks-server';
import type { Availability } from './attention';
import { isKmRun } from './roster-server';

type Db = ReturnType<typeof createServerClient>;

export const GRID_DAYS_BACK = 7;
export const GRID_DAYS_AHEAD = 7;

export interface GridCell {
  date: string;
  kind: 'planned' | 'unplanned' | 'rest';
  /** Null on unplanned and rest days. */
  color: ComplianceColor | null;
  caret: Compliance['caret'];
  /** actual ÷ planned as a whole percent on `measure`, or null. */
  pct: number | null;
  /** Only on a range the coach wrote: percent of the end that was missed, 100 inside it. `pct` stays against the middle (`plannedKm`). */
  rangePct?: number;
  measure: Compliance['measure'];
  name: string | null;
  optional: boolean;
  plannedKm: number | null;
  /** Both ends, only of a range the coach wrote. `plannedKm` stays the middle. */
  plannedKmMin?: number;
  plannedKmMax?: number;
  /** Km run that day: the session's run on a planned day, every run on an unplanned one. */
  doneKm: number | null;
  /** The day's other workouts (graded-weeks-server `others`), each by its own run. Counted in `past`; the cell is the day's row. */
  sameDay?: GridCell[];
  /** On a `sameDay` cell: neither done nor missed, the day's runs do not say. In no count. */
  notJudged?: true;
  /** Only with `runKm: true` (`week=plan`): `doneKm` without rides (isKmRun), null when none. On a planned day it is
   *  the session's run, so it equals `doneKm`: assessWeek grades runs only and never gives a ride to a session. */
  runKm?: number | null;
}

export interface GridRunner {
  id: string;
  name: string;
  avatarUrl: string | null;
  availability: Availability;
  availabilityFrom?: string;
  availabilityUntil?: string | null;
  cells: GridCell[];
  /** Planned sessions up to today, by colour (grey = an optional not run, or today not yet run). */
  past: Record<ComplianceColor, number>;
}

export interface GridPack {
  squad: number | null;
  pack: string | null;
  groupId: string | null;
  runners: GridRunner[];
}

export interface TeamGridPayload {
  meta: { today: string; center: string; from: string; to: string; days: string[] };
  packs: GridPack[];
}

const km1 = (m: number | null | undefined) => (m && m > 0 ? Math.round(m / 100) / 10 : null);

/** The days around `center`, inclusive. */
export function gridDays(center: string): string[] {
  return Array.from({ length: GRID_DAYS_BACK + GRID_DAYS_AHEAD + 1 }, (_, i) => addDaysToDateStr(center, i - GRID_DAYS_BACK));
}

/** One runner's cells (pure). `workouts` are every graded session of the weeks covering `days`. */
export function gridCells(
  days: string[],
  today: string,
  workouts: WorkoutAdherence[],
  runs: ActualActivity[],
  others: OtherRow[] = [],
  withRunKm = false,
): GridCell[] {
  return days.map((date) => {
    // One that can't be judged is grey, never "not done".
    const sameDay = others.filter((w) => w.date === date).map((w): GridCell => {
      const [cell] = gridCells([date], today, [w], [], [], withRunKm);
      return cell;
    });
    const onDay = workouts.filter((w) => w.date === date);
    const w = onDay.find((x) => !x.planned.optional) ?? onDay[0] ?? null;
    if (w) {
      const optional = !!w.planned.optional;
      const row = boardRow(w, today, null, { optional });
      const low = km1(row.plannedMinM), high = km1(row.plannedMaxM);
      const c: Compliance = row.compliance.measure === 'distance' && !(row.actualM && row.actualM > 0)
        ? { color: 'green', caret: null, ratio: null, measure: null }
        : row.compliance;
      return {
        date,
        kind: 'planned',
        color: c.color,
        caret: c.caret,
        pct: c.ratio != null ? Math.round(c.ratio * 100) : null,
        ...(c.rangeRatio != null ? { rangePct: Math.round(c.rangeRatio * 100) } : {}),
        measure: c.measure,
        name: w.name || null,
        optional,
        plannedKm: km1(row.plannedM),
        ...(low != null && high != null ? { plannedKmMin: low, plannedKmMax: high } : {}),
        doneKm: w.completed ? km1(row.actualM) : null,
        ...(w.notJudged ? { color: 'grey' as const, caret: null, pct: null, measure: null, notJudged: true as const } : {}),
        ...(sameDay.length ? { sameDay } : {}),
        ...(withRunKm ? { runKm: w.completed && w.actual && isKmRun(w.actual) ? km1(row.actualM) : null } : {}),
      };
    }
    const dayActs = runs.filter((r) => r.date === date && r.distance > 0);
    const metersOf = (list: ActualActivity[]) => list.reduce((t, r) => t + r.distance, 0);
    const meters = metersOf(dayActs);
    return {
      date,
      kind: meters > 0 ? 'unplanned' : 'rest',
      color: null, caret: null, pct: null, measure: null, name: null, optional: false,
      plannedKm: null,
      doneKm: km1(meters),
      ...(withRunKm ? { runKm: km1(metersOf(dayActs.filter(isKmRun))) } : {}),
    };
  });
}

/**
 * One runner's cells out of their graded weeks (pure). In a week with no grade (`noGrade`: nobody knows which pack's
 * paces are theirs) a session that was run is grey, with its km; `ungraded` = those days, for a count of what was done.
 */
export function runnerCells(
  days: string[],
  today: string,
  weeks: Array<Pick<GradedRunner['weeks'][number], 'adh' | 'noGrade' | 'others'>>,
  runs: ActualActivity[],
  withRunKm = false,
): { cells: GridCell[]; ungraded: Set<string> } {
  // The session the cell is about, as gridCells picks it.
  const ungraded = new Set(weeks.filter((g) => g.noGrade).flatMap((g) => g.adh.workouts
    .filter((w) => w.completed && w === (g.adh.workouts.find((x) => x.date === w.date && !x.planned.optional) ?? g.adh.workouts.find((x) => x.date === w.date)))
    .map((w) => w.date)));
  const cells = gridCells(days, today, weeks.flatMap((g) => g.adh.workouts), runs, weeks.flatMap((g) => g.others ?? []), withRunKm).map((c) => {
    if (c.kind !== 'planned' || !ungraded.has(c.date)) return c;
    const { rangePct: _none, ...cell } = c;
    return { ...cell, color: 'grey' as const, caret: null, pct: null, measure: null };
  });
  return { cells, ungraded };
}

export function pastCounts(cells: GridCell[], today: string): Record<ComplianceColor, number> {
  const out: Record<ComplianceColor, number> = { green: 0, yellow: 0, orange: 0, red: 0, grey: 0 };
  for (const c of cells.flatMap((x) => [x, ...(x.sameDay ?? [])])) if (c.kind === 'planned' && c.color && !c.notJudged && c.date <= today) out[c.color] += 1;
  return out;
}

/** Packs in squad order (1, 2, 3, then no pack), runners by name inside each (pure). */
export function groupByPack(runners: Array<GridRunner & Pick<GradedRunner, 'squad' | 'pack' | 'groupId' | 'break'>>): GridPack[] {
  const packs = new Map<string, GridPack>();
  for (const r of runners) {
    const key = r.groupId ?? '';
    const p = packs.get(key) || { squad: r.squad, pack: r.pack, groupId: r.groupId, runners: [] };
    p.runners.push({ id: r.id, name: r.name, avatarUrl: r.avatarUrl, availability: r.availability, ...breakDays(r.break), cells: r.cells, past: r.past });
    packs.set(key, p);
  }
  const order = (p: GridPack) => (p.squad ?? 99) * 1000 + (p.groupId ? 0 : 1);
  return [...packs.values()]
    .sort((a, b) => order(a) - order(b) || String(a.pack ?? '').localeCompare(String(b.pack ?? '')))
    .map((p) => ({ ...p, runners: p.runners.sort((a, b) => a.name.localeCompare(b.name, 'he')) }));
}

export async function computeTeamGrid(
  db: Db,
  opts: { scope: Set<string> | null; center?: string | null; groupId?: string | null; now?: Date; runKm?: boolean },
): Promise<TeamGridPayload> {
  const today = israelToday(opts.now);
  const center = opts.center || today;
  const days = gridDays(center);
  const from = days[0];
  const to = days[days.length - 1];
  const weeks: string[] = [];
  for (let w = planWeekStartOf(from); w <= to; w = addDaysToDateStr(w, 7)) weeks.push(w);

  const graded = await loadGradedWeeks(db, { weeks, runsTo: today, scope: opts.scope, groupId: opts.groupId });
  const runners = graded.map((r) => {
    const { cells } = runnerCells(days, today, r.weeks, r.runs, opts.runKm);
    return { ...r, cells, past: pastCounts(cells, today) };
  });
  return { meta: { today, center, from, to, days }, packs: groupByPack(runners) };
}
