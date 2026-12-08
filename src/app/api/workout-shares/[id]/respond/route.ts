import { respondToShare, shareGate } from '@/lib/workout-shares/server';

export const dynamic = 'force-dynamic';

/**
 * POST /api/workout-shares/:id/respond { action: 'seen' | 'join' | 'decline' } → { share }
 * (d0112, flag native_workout_share — default off → 404 feature_off).
 *
 * Only a recipient (the share's member, or a member of its pack) may answer; anyone else gets the same
 * 404 not_found as a share that doesn't exist. `seen` never overwrites a join/decline. A real answer
 * notifies the sender (flag notif_workout_share).
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const g = await shareGate(request);
  if (g.denied) return g.denied;
  const { id } = await ctx.params;
  return respondToShare(request, g, id);
}
