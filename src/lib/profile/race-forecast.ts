import { estimateFinish } from '@/lib/academy/goal';

// ── Profile v5 (45.5), סקירה race card: זמן צפוי · יעד · פער ──────────────────
//
// HANDOFF §5: "The forecast is academy-only today; for non-academy members it is not
// computed." §10.2 and the owner's 19.12 11:30 default agree: no forecast outside the
// academy, so the card hides זמן צפוי and פער. This module says so explicitly
// (`available: false, reason: 'not_academy'`) instead of leaving the client to infer it
// from a missing number, and gives an academy trainee the estimate the academy already
// makes (estimateFinish: Riegel from the latest approved 30-minute test), so the profile
// and the academy goal card print one number.

export type RaceForecastReason = 'not_academy' | 'no_race_distance' | 'no_threshold_test' | 'out_of_range';

export interface RaceForecast {
  athleteId: string;
  isAcademy: boolean;
  available: boolean;
  reason: RaceForecastReason | null;
  distanceKm: number | null;
  forecast: { realisticSec: number; ambitiousSec: number; conservativeSec: number; source: 'academy_threshold_test' } | null;
  goalSec: number | null;
  /** realistic − goal: positive is slower than the goal, negative faster. Null without both. */
  gapSec: number | null;
}

export interface RaceForecastInput {
  athleteId: string;
  isAcademy: boolean;
  distanceKm?: number | null;
  goalSec?: number | null;
  thresholdSecPerKm?: number | null;
}

export function raceForecastFor(input: RaceForecastInput): RaceForecast {
  const none = (reason: RaceForecastReason, distanceKm: number | null = null): RaceForecast => ({
    athleteId: input.athleteId, isAcademy: input.isAcademy, available: false, reason,
    distanceKm, forecast: null, goalSec: input.isAcademy ? input.goalSec ?? null : null, gapSec: null,
  });
  // Not computed outside the academy, whatever else is known (HANDOFF §5, §10.2).
  if (!input.isAcademy) return none('not_academy');
  const distanceKm = input.distanceKm && input.distanceKm > 0 ? input.distanceKm : null;
  if (!distanceKm) return none('no_race_distance');
  if (!input.thresholdSecPerKm) return none('no_threshold_test', distanceKm);
  const est = estimateFinish(input.thresholdSecPerKm, distanceKm);
  if (!est) return none('out_of_range', distanceKm);
  const goalSec = input.goalSec && input.goalSec > 0 ? input.goalSec : null;
  return {
    athleteId: input.athleteId,
    isAcademy: true,
    available: true,
    reason: null,
    distanceKm,
    forecast: { realisticSec: est.realistic, ambitiousSec: est.ambitious, conservativeSec: est.conservative, source: 'academy_threshold_test' },
    goalSec,
    gapSec: goalSec != null ? est.realistic - goalSec : null,
  };
}
