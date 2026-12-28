import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parseJsonBody } from '@/lib/api/parse-body';
import { createServerClient } from '@/lib/supabase/server';
import { requireAthlete, requireSession, authError } from '@/lib/auth-session';
import { FEED_SELECT, projectFeedItem } from '@/lib/feed/project';
import { sanitizeMediaList, storedMediaEntry } from '@/lib/feed/media';
import { recipientsWhoMaySee } from '@/lib/feed/author-gate';
import { notifyMentions } from '@/lib/feed/notify';
import { clipPreview } from '@/lib/feed/mentions';
import { resolveAudience } from '@/lib/push';
import { legacyPush } from '@/lib/notifications/legacy-transport';
import { withSendName } from '@/lib/notifications/send-approval';
import { sendNotification } from '@/lib/notifications/send';
import { unifiedSendersOn } from '@/lib/notifications/unified-flag';
import type { NotificationLocale } from '@/lib/notifications/locale';
import { feedPostCopy } from '@/lib/notifications/copy';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const PostBody = z.looseObject({ body: z.string().nullish(), media: z.array(z.unknown()).nullish() });

const MAX_BODY_LENGTH = 5000;
const MAX_IMAGES = 4;

/** POST /api/feed/posts  { body?, media?: [{ path, url, w, h }] } */
export async function POST(request: Request) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);

  try {
    const parsed = await parseJsonBody(request, PostBody);
    if (!parsed.ok) return parsed.response;
    const payload = parsed.data;
    const body = typeof payload?.body === 'string' ? payload.body.trim() : '';
    const rawMedia: unknown[] = Array.isArray(payload?.media) ? payload.media : [];

    if (body.length > MAX_BODY_LENGTH) {
      return NextResponse.json(
        { error: `Post is too long (max ${MAX_BODY_LENGTH})` },
        { status: 400 },
      );
    }
    if (rawMedia.length > MAX_IMAGES) {
      return NextResponse.json({ error: `Up to ${MAX_IMAGES} images per post` }, { status: 400 });
    }

    const supabase = createServerClient();
    const media = sanitizeMediaList(rawMedia, auth.user.athleteId).map((m) => storedMediaEntry(m, supabase.storage.from('feed-media').getPublicUrl(m.path).data.publicUrl));

    if (!body && media.length === 0) {
      return NextResponse.json({ error: 'Add some text or a photo' }, { status: 400 });
    }

    const now = new Date().toISOString();

    const { data: created, error } = await supabase
      .from('feed_items')
      .insert({
        type: 'post',
        author_athlete_id: auth.user.athleteId,
        body: body || null,
        media: media.length > 0 ? media : null,
        occurred_at: now,
        group_id: auth.user.groupId,
      })
      .select(FEED_SELECT)
      .single();
    if (error) throw error;

    // An empty context is CORRECT here and only here: the row was created a
    // statement ago, so it has no likes, no comments and no plan verdict to miss.
    // Anywhere that projects an EXISTING item wants `loadFeedContext` instead —
    // see lib/feed/context.ts for what silently defaulting these away looked like.
    const item = projectFeedItem(created, {
      viewerAthleteId: auth.user.athleteId,
      viewerIsStaff: auth.user.isStaff,
      likedItemIds: new Set<string>(),
    });

    // Previously only a REACTION to a post ever notified anyone (the author,
    // on like/comment) — the post itself was silent to everyone else in the
    // group. Same "what my teammates are up to" bucket as feed reactions.
    try {
      if (auth.user.groupId) {
        const group = (await resolveAudience('group', auth.user.groupId, { wholePack: true, someWillDo: true }))
          .filter((s) => s.athlete_id !== auth.user.athleteId);
        // The preview goes only to those who may open the post: a group can hold youth and adults.
        const maySee = new Set(await recipientsWhoMaySee(supabase, created.id, [...new Set(group.map((s) => s.athlete_id))]));
        const subs = group.filter((s) => maySee.has(s.athlete_id));
        if (subs.length > 0) {
          const preview = clipPreview(body, 80);
          const push = (locale: NotificationLocale) => ({
            ...feedPostCopy(locale, { name: auth.user.name, preview }),
            url: `/feed?item=${created.id}`,
            tag: `feed-post-${created.id}`,
            category: 'teammates' as const,
            // The author — routes the group push through the actor gate in sendPushDetailed.
            actorAthleteId: auth.user.athleteId,
          });
          // notif_unified_senders (d0112): the group minus the author, resolved above, as before.
          if (await unifiedSendersOn()) await sendNotification('feed_post', { devices: subs }, { push });
          else await withSendName('feed_post', () => legacyPush.localized(subs, push));
        }
      }
    } catch {
      // best-effort — never let a push failure affect post creation
    }

    try {
      await notifyMentions({ feedItemId: created.id, body, actorAthleteId: auth.user.athleteId, actorName: auth.user.name, kind: 'post' });
    } catch {
      // best-effort — never let a push failure affect post creation
    }

    return NextResponse.json({ item });
  } catch (err: unknown) {
    console.error('Feed post create error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}

/**
 * DELETE /api/feed/posts?id=… — soft-delete own post; staff may delete any.
 *
 * Posts and announcements only: activity items are generated from Garmin syncs and
 * would simply reappear, so hiding a run is a visibility concern, not a delete.
 *
 * Announcements are staff-only both ways — nobody authored them (see
 * lib/feed/announce.ts), so there is no "own" case, and an admin who broadcasts the
 * wrong date needs to be able to take the card down without a SQL editor.
 */
export async function DELETE(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);

  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });

    const supabase = createServerClient();
    const { data: item } = await supabase
      .from('feed_items')
      .select('id, type, author_athlete_id, deleted_at')
      .eq('id', id)
      .maybeSingle();

    if (!item || item.deleted_at) {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 });
    }
    if (item.type !== 'post' && item.type !== 'announcement') {
      return NextResponse.json({ error: 'Only posts can be deleted' }, { status: 400 });
    }
    if (item.type === 'announcement' && !auth.user.isStaff) {
      return NextResponse.json({ error: 'Not allowed to delete this post' }, { status: 403 });
    }
    if (item.type === 'post' && item.author_athlete_id !== auth.user.athleteId && !auth.user.isStaff) {
      return NextResponse.json({ error: 'Not allowed to delete this post' }, { status: 403 });
    }

    const { error } = await supabase
      .from('feed_items')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', id);
    if (error) throw error;

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    console.error('Feed post delete error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}
