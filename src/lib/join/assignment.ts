/**
 * Roi 12.12 item 13 — the sign-up questionnaire ends with an assignment: a pack, the frontal
 * academy, or the online academy. Pure; the signup status route (POST /api/public/signup/status)
 * adds it behind flag `signup_assignment` (club scope, default off).
 *
 * The rule, in order:
 *   1. `canAttend === false` (can't come to the club's practices) → academy_online.
 *   2. A best time → its marathon equivalent (Riegel, lib/join/pace `equivalent`) → the pack it
 *      fits (`recommend`: the fastest pack whose goal it is within) → pack.
 *   3. Slower than every pack, no race yet, or no usable time → academy_frontal.
 * The same `recommend` the join flow shows the applicant, so the screen and the answer agree.
 * `academyInterest` alone never overrides a pack fit: it is shown to the approver, who decides.
 */
import { equivalent, packGoal, recommend, type Distance } from './pace';

export type AssignmentKind = 'pack' | 'academy_frontal' | 'academy_online';
export type AssignmentReason = 'cannot_attend' | 'fits_pack' | 'slower_than_packs' | 'no_time';

export interface Assignment {
  kind: AssignmentKind;
  packId?: string;
  reason: AssignmentReason;
  /** The marathon equivalent the rule used, seconds; null when there was no time. */
  marathonEqSec: number | null;
}

const DISTANCES: Distance[] = ['marathon', 'half', '10k', '5k'];

export function assignmentFor(rawIntake: unknown, packs: Array<{ id: string; name: string | null }>): Assignment | null {
  if (!rawIntake || typeof rawIntake !== 'object') return null;
  const r = rawIntake as Record<string, unknown>;
  if (r.canAttend === false) return { kind: 'academy_online', reason: 'cannot_attend', marathonEqSec: null };
  const dist = DISTANCES.includes(r.bestDistance as Distance) ? (r.bestDistance as Distance) : null;
  const secs = typeof r.bestSeconds === 'number' && r.bestSeconds > 600 && r.bestSeconds < 8 * 3600 ? r.bestSeconds : null;
  if (!dist || !secs) return { kind: 'academy_frontal', reason: 'no_time', marathonEqSec: null };
  const eq = Math.round(equivalent(secs, dist, 'marathon'));
  const withGoals = packs
    .map((p) => ({ id: p.id, goal: packGoal(p.name ?? '') }))
    .filter((p): p is { id: string; goal: number } => p.goal != null);
  const fit = recommend(eq, withGoals);
  if (fit) return { kind: 'pack', packId: fit.id, reason: 'fits_pack', marathonEqSec: eq };
  return { kind: 'academy_frontal', reason: 'slower_than_packs', marathonEqSec: eq };
}
