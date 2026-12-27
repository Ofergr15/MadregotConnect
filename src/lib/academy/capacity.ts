/**
 * Coach capacity for the manager's assignment sheet and overview: the academy setting `coachCapacity`, the one the
 * pairing board uses. `athletes.academy_capacity` (migration 188) is written by no code and is not the ceiling (F-05).
 * Only the manager assigns (isAcademyManager) — a coach never reaches this.
 */

export const DEFAULT_CAPACITY = 8;
/** "Near cap" once this many seats or fewer remain. */
export const NEAR_CAP_SEATS = 1;

export type LoadState = 'open' | 'near' | 'full' | 'over';

export function capacityOf(raw: number | null | undefined): number {
  return Number.isInteger(raw) && (raw as number) > 0 ? (raw as number) : DEFAULT_CAPACITY;
}

export function loadState(active: number, capacity: number): LoadState {
  if (active > capacity) return 'over';
  if (active === capacity) return 'full';
  if (capacity - active <= NEAR_CAP_SEATS) return 'near';
  return 'open';
}
