import { youthHidesTarget } from '@/lib/youth/world';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parseJsonBody } from '@/lib/api/parse-body';
import { createServerClient } from '@/lib/supabase/server';
import { notifyAthlete } from '@/lib/push';
import { followCopy } from '@/lib/notifications/copy';
import { requireCallerForAthlete } from '@/lib/auth/self-or-staff';
import { teammateHref } from '@/lib/athletes/profile-link';
import { nameOr } from '@/lib/notifications/catalog';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const FollowBody = z.looseObject({
  followerId: z.string().optional(),
  followeeId: z.string().optional(),
});

/**
 * The caller has to BE the follower (or be staff acting for them).
 *
 * `followerId` is the actor in both directions, and neither handler used to
 * check it: a forged POST made any athlete appear to follow any other — and
 * fired a "X started following you 👋" push in their name — while a forged
 * DELETE quietly severed a follow neither party asked to end. Following is what
 * the feed is built on, so both directions are worth gating.
 */
async function gateAsFollower(request: Request, followerId: string): Promise<Response | null> {
  const { denied } = await requireCallerForAthlete(request, followerId);
  return denied;
}

// POST /api/athletes/follow { followerId, followeeId }
// Asymmetric, instant follow (no approval — same trust model as clicking
// Follow on a public Strava profile; this is a closed club, not a public
// platform, so there's no private-account concept to gate on). Idempotent:
// a repeat call for an already-following pair is a no-op, not an error, so
// the UI never has to special-case a double-tap or a stale button state.
export async function POST(request: Request) {
  try {
    const parsed = await parseJsonBody(request, FollowBody);
    if (!parsed.ok) return parsed.response;
    const { followerId, followeeId } = parsed.data;

    if (!followerId || !followeeId) {
      return NextResponse.json({ error: 'followerId and followeeId are required' }, { status: 400 });
    }
    if (followerId === followeeId) {
      return NextResponse.json({ error: 'Cannot follow yourself' }, { status: 400 });
    }

    const denied = await gateAsFollower(request, followerId);
    if (denied) return denied;

    const supabase = createServerClient();
    // Y6: no follow across the U21 closed world — in the follower's world, a youth (for an adult) or
    // another athlete (for a youth) is not there. Staff rows always pass. Fails closed.
    if (await youthHidesTarget(supabase, { athleteId: followerId, isStaff: false }, followeeId)) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    // ignoreDuplicates + select(): a genuinely new follow returns the inserted
    // row; an already-following repeat call returns nothing — that distinction
    // is exactly "should this notify" (never re-notify for the same pair).
    const { data, error } = await supabase
      .from('athlete_follows')
      .upsert({ follower_id: followerId, followee_id: followeeId }, { onConflict: 'follower_id,followee_id', ignoreDuplicates: true })
      .select('follower_id');

    if (error) throw error;

    if ((data || []).length > 0) {
      // New follow — let the followee know. Best-effort, never blocks the follow.
      try {
        const { data: follower } = await supabase.from('athletes').select('name, avatar_url').eq('id', followerId).maybeSingle();
        await notifyAthlete({
          athleteId: followeeId,
          kind: 'follow',
          actorAthleteId: followerId,
          copy: (locale) => followCopy(locale, { name: nameOr(locale, follower?.name, 'fallback.someone') }),
          url: teammateHref(followerId) ?? '/dashboard/profile', // who followed you, not your own profile
          tag: `follow-${followerId}-${followeeId}`,
          category: 'teammates',
          ...(follower?.avatar_url ? { icon: follower.avatar_url } : {}),
        });
      } catch { /* best-effort */ }
    }

    return NextResponse.json({ following: true });
  } catch (error) {
    console.error('Failed to follow athlete:', errorCode(error));
    return NextResponse.json({ error: 'Failed to follow athlete' }, { status: 500 });
  }
}

// DELETE /api/athletes/follow { followerId, followeeId }
// Unfollow. Also idempotent — deleting a non-existent row is not an error.
export async function DELETE(request: Request) {
  try {
    const parsed = await parseJsonBody(request, FollowBody);
    if (!parsed.ok) return parsed.response;
    const { followerId, followeeId } = parsed.data;

    if (!followerId || !followeeId) {
      return NextResponse.json({ error: 'followerId and followeeId are required' }, { status: 400 });
    }

    const denied = await gateAsFollower(request, followerId);
    if (denied) return denied;

    const supabase = createServerClient();
    const { error } = await supabase
      .from('athlete_follows')
      .delete()
      .eq('follower_id', followerId)
      .eq('followee_id', followeeId);

    if (error) throw error;

    return NextResponse.json({ following: false });
  } catch (error) {
    console.error('Failed to unfollow athlete:', errorCode(error));
    return NextResponse.json({ error: 'Failed to unfollow athlete' }, { status: 500 });
  }
}
