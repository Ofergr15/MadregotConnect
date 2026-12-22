import type { Availability, AvailabilitySetBy } from '@/lib/coach/attention';

// The runner card's "injured / paused" (web_runner_availability): PUT
// /api/athletes/[id]/availability { availability }. Pure half — mirrors native
// Coach/RunnerView's two menu toggles: each one marks, or clears back to active when the
// runner is already in that state.

export type { Availability, AvailabilitySetBy };

export const AVAILABILITY_VALUES: Availability[] = ['active', 'injured', 'paused'];

/** What tapping the injured / paused toggle sets, given the state now. */
export function nextAvailability(current: Availability, toggle: 'injured' | 'paused'): Availability {
  return current === toggle ? 'active' : toggle;
}

/** After a coach's own save: the route stores set_by = 'coach' for a mark, null for active. */
export function setByAfterCoachSave(v: Availability): AvailabilitySetBy | null {
  return v === 'active' ? null : 'coach';
}

/** A roster answer's availability, or null when it can't be trusted (unknown value). */
export function readAvailability(v: unknown): Availability | null {
  return typeof v === 'string' && (AVAILABILITY_VALUES as string[]).includes(v) ? (v as Availability) : null;
}
