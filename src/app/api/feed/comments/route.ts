import { after, NextResponse } from 'next/server';
import { errorBody } from '@/lib/api-error';
import { z } from 'zod';
import { parseJsonBody } from '@/lib/api/parse-body';
import { createServerClient } from '@/lib/supabase/server';
import { requireSession, requireAthlete, authError } from '@/lib/auth-session';
import { authorAlsoTagged, notifyFeedInteraction, notifyMentions, notifyThreadParticipants, loadFeedItemMeta } from '@/lib/feed/notify';
import { COMMENT_SELECT, projectComment, validateCommentBody } from '@/lib/feed/comments';
import { blockedAuthorIds } from '@/lib/moderation/blocks';
import { hiddenInteractorsFor, visibleItemCount, withoutHiddenInteractors } from '@/lib/feed/test-account-filter';
import { hiddenPlus } from '@/lib/athletes/test-accounts';
import { internalErrorBody } from '@/lib/api-error';
import { itemHiddenByAudience, visibleToViewer } from '@/lib/feed/audience';
import { onlyMeCardHidden } from '@/lib/feed/only-me';
import { itemAuthorHiddenFrom } from '@/lib/feed/author-gate';
import { errorCode } from '@/lib/errors/swallowed';
import { clientIdOf, insertOnce } from '@/lib/api/client-id';
import { letFirstFinish, onceFor } from '@/lib/notifications/once';

export const dynamic = 'force-dynamic';

const CommentBody = z.looseObject({ itemId: z.string().optional(), body: z.string().optional(), clientId: z.unknown().optional() });

/** GET /api/feed/comments?itemId=… — flat, oldest first (reads like a conversation). */
export async function GET(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);

  try {
    const { searchParams } = new URL(request.url);
    const itemId = searchParams.get('itemId');
    if (!itemId) return NextResponse.json({ error: 'itemId required' }, { status: 400 });

    const supabase = createServerClient();
    // A test account's comment is hidden from other non-staff members (migration 201).
    const hiddenRead = hiddenInteractorsFor(supabase as never, auth.user);
    // ...and so is a member this viewer blocked (migration 203, fails open).
    const blockedRead = blockedAuthorIds(supabase, auth.user.athleteId);
    // T121: another pack's post has no comments for this viewer (lib/feed/audience.ts). Asked alongside.
    const packHiddenRead = itemHiddenByAudience(supabase, itemId, auth.user);
    const [{ data, error }, authorHidden] = await Promise.all([
      supabase
        .from('feed_comments')
        .select(COMMENT_SELECT)
        .eq('feed_item_id', itemId)
        .is('deleted_at', null)
        .order('created_at', { ascending: true })
        .limit(200),
      itemAuthorHiddenFrom(supabase, auth.user, itemId),
    ]);
    if (error) throw error;
    // As an item that does not exist answers here: a different answer would say that it does.
    if (authorHidden) return NextResponse.json({ comments: [] });
    if (await packHiddenRead) return NextResponse.json(errorBody(404, 'Feed item not found'), { status: 404 });

    // hiddenPlus, not a spread: a test-account caller's hidden set is an allow list (App Review).
    const hidden = hiddenPlus(await hiddenRead, await blockedRead);
    const comments = withoutHiddenInteractors(data || [], hidden).map((row) =>
      projectComment(row, auth.user.athleteId, auth.user.isStaff),
    );
    return NextResponse.json({ comments });
  } catch (err: unknown) {
    console.error('Feed comments fetch error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}

/** POST /api/feed/comments  { itemId, body, clientId? } — the same clientId again is the first comment: one row, everybody told once. */
export async function POST(request: Request) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);

  try {
    const parsed = await parseJsonBody(request, CommentBody);
    if (!parsed.ok) return parsed.response;
    const payload = parsed.data;
    const itemId = payload?.itemId;

    if (!itemId || typeof itemId !== 'string') {
      return NextResponse.json({ error: 'itemId required' }, { status: 400 });
    }
    const validation = validateCommentBody(payload?.body);
    if (!validation.ok) return NextResponse.json({ error: validation.error }, { status: 400 });
    const { body } = validation;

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

    const clientId = clientIdOf(payload.clientId);
    const { data, error, repeat } = await insertOnce<{ id: string; created_at: string; feed_item_id: string; body: string; deleted_at?: string | null }>(
      clientId,
      (id) => supabase.from('feed_comments').insert({ ...id, feed_item_id: itemId, athlete_id: auth.user.athleteId, body }).select(COMMENT_SELECT).single(),
      (id) => supabase.from('feed_comments').select(`${COMMENT_SELECT}, deleted_at`).eq('id', id).eq('athlete_id', auth.user.athleteId).maybeSingle(),
      (row) => row.feed_item_id === itemId && row.body === body,
    );
    if (error || !data) throw error;
    // Removed since, by its author or by staff: it is not shown as sent, and not written again.
    if (repeat && data.deleted_at) return NextResponse.json({ error: 'The comment was deleted', code: 'deleted' }, { status: 409 });

    // The pushes are for other people and nothing in the reply depends on them, so
    // they go out after the response (Vercel keeps the function alive for them):
    // the commenter used to wait ~0.7 s of preference and subscription reads for
    // their own comment to appear (lab 2026-10-17). A failure there no longer
    // turns a saved comment into a 500 either.
    const actor = { actorAthleteId: auth.user.athleteId, actorName: auth.user.name };
    // The item's author tagged in a comment on their own item gets ONE push — the
    // mention, which says more — not "X commented" and "X tagged you" side by side.
    const authorTagged = authorAlsoTagged(body, auth.user.athleteId, meta.authorAthleteId);
    const once = onceFor(clientId, data, repeat);
    after(async () => {
      await letFirstFinish(once);
      try {
        if (!authorTagged) {
          await notifyFeedInteraction({
            feedItemId: itemId,
            authorAthleteId: meta.authorAthleteId,
            ...actor,
            kind: 'comment',
            commentBody: body,
            itemType: meta.type,
            once,
          });
        }
      } catch (err) { console.error('Feed comment notify error:', errorCode(err)); }
      try {
        await notifyMentions({ feedItemId: itemId, body, ...actor, kind: 'comment', itemAuthorId: meta.authorAthleteId, itemType: meta.type, once });
      } catch (err) { console.error('Feed comment mention error:', errorCode(err)); }
      // SC-1: the thread's earlier commenters (flag notif_thread_replies).
      try {
        await notifyThreadParticipants({
          feedItemId: itemId,
          authorAthleteId: meta.authorAthleteId,
          audienceGroupId: meta.audienceGroupId ?? null,
          ...actor,
          commentBody: body,
          once,
        });
      } catch (err) { console.error('Feed comment thread notify error:', errorCode(err)); }
    });

    const { data: item } = await supabase
      .from('feed_items')
      .select('comment_count')
      .eq('id', itemId)
      .maybeSingle();

    return NextResponse.json({
      comment: projectComment(data, auth.user.athleteId, auth.user.isStaff),
      commentCount: await visibleItemCount(supabase as never, 'feed_comments', itemId, item?.comment_count, auth.user),
    });
  } catch (err: unknown) {
    console.error('Feed comment create error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}

/** DELETE /api/feed/comments?id=… — own comment, or any comment if staff. */
export async function DELETE(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);

  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });

    const supabase = createServerClient();
    const { data: comment } = await supabase
      .from('feed_comments')
      .select('id, athlete_id, feed_item_id, deleted_at')
      .eq('id', id)
      .maybeSingle();

    if (!comment || comment.deleted_at) {
      return NextResponse.json({ error: 'Comment not found' }, { status: 404 });
    }
    if (comment.athlete_id !== auth.user.athleteId && !auth.user.isStaff) {
      return NextResponse.json({ error: 'Not allowed to delete this comment' }, { status: 403 });
    }

    const { error } = await supabase
      .from('feed_comments')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', id);
    if (error) throw error;

    const { data: item } = await supabase
      .from('feed_items')
      .select('comment_count')
      .eq('id', comment.feed_item_id)
      .maybeSingle();

    return NextResponse.json({ success: true, commentCount: await visibleItemCount(supabase as never, 'feed_comments', comment.feed_item_id, item?.comment_count, auth.user) });
  } catch (err: unknown) {
    console.error('Feed comment delete error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}
