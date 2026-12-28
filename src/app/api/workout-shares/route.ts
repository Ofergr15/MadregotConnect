import { createShare, listShares, shareGate } from '@/lib/workout-shares/server';

export const dynamic = 'force-dynamic';

/**
 * Workout sharing (d0112, flag native_workout_share — default off → 404 feature_off).
 *
 * POST /api/workout-shares { toAthleteId | groupId, planDay: { weekStart, day } | activityId, message? }
 *   → 201 { share, notified }. The sender is the verified session's athlete — never a body field.
 *   Switch `send_approval_gate` on and staff share with a pack: `messageWaits` (`notified` 0), or `messageLost` when it could not be put up for an approval.
 * GET  /api/workout-shares?box=incoming|outgoing&limit=&before= → { box, shares, nextBefore }
 *
 * Club members only; a share is a reference (plan day / own activity), never a track.
 * Errors: { error, code } with code ∈ lib/workout-shares/model.ts SHARE_ERRORS.
 */
export async function POST(request: Request) {
  const g = await shareGate(request);
  if (g.denied) return g.denied;
  return createShare(request, g);
}

export async function GET(request: Request) {
  const g = await shareGate(request);
  if (g.denied) return g.denied;
  return listShares(request, g);
}
