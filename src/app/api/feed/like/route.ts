import { NextResponse } from 'next/server';
import { errorBody } from '@/lib/api-error';
import { z } from 'zod';
import { parseJsonBody } from '@/lib/api/parse-body';
import { createServerClient } from '@/lib/supabase/server';
import { requireAthlete, authError } from '@/lib/auth-session';
import { notifyFeedInteraction, loadFeedItemMeta } from '@/lib/feed/notify';
import {
  LIKER_SELECT,
  LIKE_PREVIEW_COUNT,
  projectLike,
} from '@/lib/feed/project';
import { hiddenInteractorsFor, withoutHiddenInteractors } from '@/lib/feed/test-account-filter';
import { visibleInteractionCounts } from '@/lib/feed/interaction-counts';
import { visibleToViewer } from '@/lib/feed/audience';
import { onlyMeCardHidden } from '@/lib/feed/only-me';
import { itemAuthorHiddenFrom } from '@/lib/feed/author-gate';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// `liked` (optional): the state to SET. Present → idempotent (a replay can't flip it back);
// absent → the old toggle, so clients that send only { itemId } behave exactly as before.
// Present but not a boolean (null, "true", 1) → 400.
const LikeBody = z.looseObject({ itemId: z.string().optional(), liked: z.boolean().optional() });

/** POST /api/feed/like  { itemId, liked?: boolean } */
export async function POST(request: Request) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);

  try {
    const parsed = await parseJsonBody(request, LikeBody);
    if (!parsed.ok) return parsed.response;
    const { itemId, liked: want } = parsed.data;
    if (!itemId || typeof itemId !== 'string') {
      return NextResponse.json({ error: 'itemId required' }, { status: 400 });
    }

    const meta = await loadFeedItemMeta(itemId);
    if (!meta) return NextResponse.json({ error: 'Feed item not found' }, { status: 404 });
    const supabase = createServerClient();
    // Before the audience rule, whose 404 is worded differently: this one has to read as "no such item".
    if (await itemAuthorHiddenFrom(supabase, auth.user, itemId)) {
      return NextResponse.json({ error: 'Feed item not found' }, { status: 404 });
    }
    // T121: another pack's post reads as not there — no like/comment on what the feed never showed.
    // ROLE-AUDIT S2: the same for someone else's run marked "רק אני".
    if (!visibleToViewer({ payload: { audienceGroupId: meta.audienceGroupId }, author_athlete_id: meta.authorAthleteId, visibility: meta.visibility }, auth.user)
      || ((meta.recordCard || meta.activityId) && await onlyMeCardHidden(supabase, auth.user, { payload: meta.recordCard, author_athlete_id: meta.authorAthleteId, activity_id: meta.activityId }))) {
      return NextResponse.json(errorBody(404, 'Feed item not found'), { status: 404 });
    }

    const athleteId = auth.user.athleteId;

    const { data: existing } = await supabase
      .from('feed_likes')
      .select('id')
      .eq('feed_item_id', itemId)
      .eq('athlete_id', athleteId)
      .maybeSingle();

    // The end state: what the caller asked for, else the opposite of now (toggle).
    const liked = want ?? !existing;
    if (liked === !!existing) {
      // Already in the asked-for state: nothing to write, nobody to tell.
    } else if (existing) {
      const { error } = await supabase.from('feed_likes').delete().eq('id', existing.id);
      if (error) throw error;
    } else {
      const { error } = await supabase
        .from('feed_likes')
        .insert({ feed_item_id: itemId, athlete_id: athleteId });
      // A double-tap race hits the UNIQUE(feed_item_id, athlete_id) constraint;
      // that's already the desired end state, so treat it as success — but the
      // request that won the race is the one that tells the author, not both.
      if (error && error.code !== '23505') throw error;

      if (!error) await notifyFeedInteraction({
        feedItemId: itemId,
        authorAthleteId: meta.authorAthleteId,
        actorAthleteId: athleteId,
        actorName: auth.user.name,
        kind: 'like',
        // A ❤️ on a run is the same thing as a 👍 from the notification, so it
        // gets announced as a kudos rather than as a like on a "post".
        itemType: meta.type,
      });
    }

    // A test account's like is hidden from other non-staff members (migration 201).
    const hidden = await hiddenInteractorsFor(supabase as never, auth.user);
    const [{ data: item }, { data: topLikes }] = await Promise.all([
      supabase.from('feed_items').select('like_count').eq('id', itemId).maybeSingle(),
      supabase
        .from('feed_likes')
        .select(LIKER_SELECT)
        .eq('feed_item_id', itemId)
        .order('created_at', { ascending: false })
        .limit(LIKE_PREVIEW_COUNT + hidden.size),
    ]);
    // One source for the count (lib/feed/interaction-counts, task 257): the card, the run detail
    // and this answer all subtract the same hidden rows.
    const counts = item ? (await visibleInteractionCounts(supabase as never, [{ ...item, id: itemId }], auth.user, hidden)).get(itemId) : null;

    const likePreview = withoutHiddenInteractors(topLikes || [], hidden)
      .slice(0, LIKE_PREVIEW_COUNT)
      .map(projectLike)
      .filter(projected => projected !== null)
      .map(projected => projected.liker);

    return NextResponse.json({ liked, likeCount: counts?.likes ?? 0, likePreview });
  } catch (err: unknown) {
    console.error('Feed like error:', errorCode(err));
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}
