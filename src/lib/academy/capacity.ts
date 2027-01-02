/**
 * NOT A LIMIT any more (the owner, 2.1.2027: one coach takes the whole pack, with no limit of trainees). The number still travels for app builds
 * that read it, and the state they get is always 'open'.
 *
 * Coach capacity for the manager's assignment sheet and overview: the academy setting `coachCapacity`, the one the
 * pairing board uses. `athletes.academy_capacity` (migration 188) is written by no code and is not the ceiling (F-05).
 * Only the manager assigns (isAcademyManager) — a coach never reaches this.
 */

export const DEFAULT_CAPACITY = 8;
export type LoadState = 'open' | 'near' | 'full' | 'over';

export function capacityOf(raw: number | null | undefined): number {
  return Number.isInteger(raw) && (raw as number) > 0 ? (raw as number) : DEFAULT_CAPACITY;
}
