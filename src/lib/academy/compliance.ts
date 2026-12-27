/**
 * The colour strip down the side of every workout in the week, and the week's totals.
 *
 * TrainingPeaks' compliance colours, which is the one thing about that product coaches
 * say they would miss: the strip says how a session went before anyone reads a number.
 *
 *     green   within ±20% of the plan            (80–120%)
 *     yellow  a bit under or over, with ▼ / ▲    (50–79% · 121–150%)
 *     orange  far from it, with the caret        (< 50% · > 150%)
 *     red     not done, and the day has passed
 *     grey    not yet
 *
 * Measured on whatever the session was PLANNED in: a session written in kilometres is
 * judged on distance, one written in minutes on time. Judging a 40-minute easy run on
 * distance would grade the athlete against this app's guess of their pace.
 *
 * A range the coach wrote ("8–13 km", "40–60 min") is judged on its two ends: inside is
 * green, and outside it the END THAT WAS MISSED is what it is compared with — orange under
 * half of the low end or over 150% of the top, else yellow. A range gets the few percent a
 * GPS is off by (lib/plans/plan-range) and not the ±20%.
 *
 * A session in km whose run has no distance, and was long enough (adherence `noDistance`), is done: green, with no measure.
 *
 * Today is grey until it is run: a session at 18:00 is not missed at 09:00.
 *
 * Pure, clock passed in.
 */

import { againstRange, shareOfRange } from '@/lib/plans/plan-range';

export type ComplianceColor = 'green' | 'yellow' | 'orange' | 'red' | 'grey';

export interface Compliance {
  color: ComplianceColor;
  /** ▲ more than planned, ▼ less. Null on green, red and grey. */
  caret: 'up' | 'down' | null;
  /** actual ÷ planned on the measure used, or null when there is nothing to divide. */
  ratio: number | null;
  /** Only on a range the coach wrote: the share of the range (plan-range `shareOfRange`). `ratio` stays against its middle, which older apps print. */
  rangeRatio?: number;
  measure: 'distance' | 'time' | null;
}

/** Both ends of a range the coach wrote, in metres or seconds. */
export interface WrittenRange {
  measure: 'distance' | 'time';
  min: number;
  max: number;
}

export interface ComplianceInput {
  date: string;
  today: string;
  completed: boolean;
  plannedM: number | null;
  actualM: number | null;
  plannedSec: number | null;
  actualSec: number | null;
  /** The plan stated a time, rather than this app estimating one. */
  plannedInTime?: boolean;
  /** The range the coach wrote (board.ts `writtenRange`); it decides the measure and the colour. */
  range?: WrittenRange | null;
  /** adherence.ts `noDistance`. */
  noDistance?: true;
}

function rangeCompliance(range: WrittenRange, actual: number): Compliance {
  const ratio = actual / ((range.min + range.max) / 2);
  const rangeRatio = shareOfRange(actual, range.min, range.max);
  const side = againstRange(actual, range.min, range.max);
  if (side === 'on_target') return { color: 'green', caret: null, ratio, rangeRatio, measure: range.measure };
  const far = side === 'under' ? actual < range.min * 0.5 : actual > range.max * 1.5;
  return { color: far ? 'orange' : 'yellow', caret: side === 'under' ? 'down' : 'up', ratio, rangeRatio, measure: range.measure };
}

export function complianceOf(input: ComplianceInput): Compliance {
  const { date, today, completed } = input;
  if (!completed) {
    return date < today
      ? { color: 'red', caret: null, ratio: null, measure: null }
      : { color: 'grey', caret: null, ratio: null, measure: null };
  }

  if (input.noDistance) return { color: 'green', caret: null, ratio: null, measure: null };

  const ran = input.range?.measure === 'time' ? input.actualSec : input.actualM;
  if (input.range && ran != null) return rangeCompliance(input.range, ran);

  const useTime = input.plannedInTime || !(input.plannedM && input.plannedM > 0);
  const planned = useTime ? input.plannedSec : input.plannedM;
  const actual = useTime ? input.actualSec : input.actualM;
  // Done, but nothing to compare against (an open session): it happened, and that is
  // what the athlete was asked for.
  if (!planned || planned <= 0 || actual == null) {
    return { color: 'green', caret: null, ratio: null, measure: null };
  }

  const ratio = actual / planned;
  const measure = useTime ? 'time' : 'distance';
  // Rounded to whole percent before banding, so 79.96% reads as the 80% the screen prints.
  const pct = Math.round(ratio * 100);
  if (pct >= 80 && pct <= 120) return { color: 'green', caret: null, ratio, measure };
  const caret = pct > 100 ? 'up' : 'down';
  if (pct >= 50 && pct <= 150) return { color: 'yellow', caret, ratio, measure };
  return { color: 'orange', caret, ratio, measure };
}

/** The strip's colour as the mockup draws it. */
export const COMPLIANCE_HEX: Record<ComplianceColor, string> = {
  green: '#1FA55B',
  yellow: '#E8B630',
  orange: '#EE8A3C',
  red: '#E5484D',
  grey: '#D5D6DE',
};

export interface WeekTotalsInput {
  completed: boolean;
  plannedM: number | null;
  actualM: number | null;
  plannedSec: number | null;
  actualSec: number | null;
  /**
   * Not a prescribed session: an optional one or a day before joining (not planned,
   * its run's km still counted as done), or a run no session claimed (`unplanned`:
   * done km and time only).
   */
  notPlanned?: boolean;
}

export interface WeekTotals {
  plannedKm: number;
  doneKm: number;
  plannedCount: number;
  doneCount: number;
  plannedSec: number;
  doneSec: number;
}

/**
 * Planned versus done for the week: kilometres, sessions, time.
 *
 * "Done" counts what was actually run — a session run long counts its real kilometres —
 * so the bar can pass 100%, which is a true statement about the week.
 */
export function weekTotals(rows: WeekTotalsInput[]): WeekTotals {
  const out: WeekTotals = { plannedKm: 0, doneKm: 0, plannedCount: 0, doneCount: 0, plannedSec: 0, doneSec: 0 };
  for (const r of rows) {
    if (!r.notPlanned) {
      out.plannedCount += 1;
      out.plannedKm += (r.plannedM ?? 0) / 1000;
      out.plannedSec += r.plannedSec ?? 0;
    }
    if (r.completed) {
      if (!r.notPlanned) out.doneCount += 1;
      out.doneKm += (r.actualM ?? 0) / 1000;
      out.doneSec += r.actualSec ?? 0;
    }
  }
  out.plannedKm = Math.round(out.plannedKm * 10) / 10;
  out.doneKm = Math.round(out.doneKm * 10) / 10;
  out.plannedSec = Math.round(out.plannedSec);
  out.doneSec = Math.round(out.doneSec);
  return out;
}

/** 0..1 for a meter, capped so an over-run week fills the bar rather than breaking it. */
export function meterFraction(done: number, planned: number): number {
  if (!(planned > 0)) return done > 0 ? 1 : 0;
  return Math.max(0, Math.min(1, done / planned));
}
