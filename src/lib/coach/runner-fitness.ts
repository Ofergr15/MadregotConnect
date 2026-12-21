/**
 * TP §2 rank 7 — fitness / fatigue / form for CLUB runners on the staff runner card.
 *
 * The engine is the academy's (lib/academy/pmc.ts over load-server.ts loads, shaped by
 * load-payload.ts `buildLoadPayload`). What a club runner lacks is a threshold: most never
 * ran a 30-minute test. Until one exists, T is the runner's pack lane reference — the
 * squad's marathon goal stated as a threshold (senior-pick.ts `laneReferences`), the same
 * number the workout book resolves that lane's paces against. A runner outside the three
 * lanes has no T, and the engine prices what it can by HR.
 *
 * Pure: the route reads, this decides.
 */

import { resolveGroup } from '@/lib/utils';
import { laneReferences } from '@/lib/academy/senior-pick';
import type { Lane } from '@/lib/academy/group-lane';
import type { LoadPayload } from '@/lib/academy/load-payload';

export interface LaneThreshold {
  lane: Lane;
  thresholdSec: number;
}

/** The lane of a pack name (`resolveGroup`) and its reference threshold, or null off-lane. */
export function laneThresholdFor(groupName: string | null | undefined): LaneThreshold | null {
  const index = resolveGroup(groupName ?? '').index;
  if (index < 0 || index > 2) return null;
  const lane = (index + 1) as Lane;
  const refs = laneReferences([{ name: groupName ?? null, lane }]);
  const sec = refs[lane];
  return sec > 0 ? { lane, thresholdSec: sec } : null;
}

export type FitnessBasis =
  | { kind: 'test'; thresholdSec: number | null; testDate: string | null }
  | { kind: 'lane'; thresholdSec: number; lane: Lane }
  | { kind: 'none' };

export interface RunnerFitness {
  athleteId: string;
  basis: FitnessBasis;
  status: LoadPayload['status'];
  range: LoadPayload['range'];
  today: LoadPayload['today'];
  series: LoadPayload['series'];
  weekly: LoadPayload['weekly'];
  formWeeks: LoadPayload['formWeeks'];
  firstLoadDate: string | null;
}

/**
 * The card's answer. The lane basis never reports a test date: the stand-in starts at
 * LANE_BASIS_DATE, which is not a test anyone ran.
 */
export function shapeRunnerFitness(
  athleteId: string,
  payload: LoadPayload,
  basis: 'test' | 'lane' | 'none',
  lane: LaneThreshold | null,
): RunnerFitness {
  const b: FitnessBasis = basis === 'test'
    ? { kind: 'test', thresholdSec: payload.thresholdSec, testDate: payload.basisTestDate }
    : basis === 'lane' && lane
      ? { kind: 'lane', thresholdSec: lane.thresholdSec, lane: lane.lane }
      : { kind: 'none' };
  return {
    athleteId,
    basis: b,
    status: payload.status,
    range: payload.range,
    today: payload.today,
    series: payload.series,
    weekly: payload.weekly,
    formWeeks: payload.formWeeks,
    firstLoadDate: payload.firstLoadDate,
  };
}
