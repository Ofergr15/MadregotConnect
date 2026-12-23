import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { logWeek } from '@/lib/week-setup/server';
import { israelToday } from '@/lib/utils';
import { weekOfAction } from '@/lib/week-setup/log';
import { israelParts } from '@/lib/week-setup/model';
import { createServerClient } from '@/lib/supabase/server';
import { publishGate } from '@/lib/access/publish-gate';
import { resolveAudience } from '@/lib/push';
import { legacyPush } from '@/lib/notifications/legacy-transport';
import { sendNotification } from '@/lib/notifications/send';
import { unifiedSendersOn } from '@/lib/notifications/unified-flag';
import { publishAnnouncement } from '@/lib/feed/announce';
import { audienceTargets, readAudience, splitMessage } from '@/lib/publish/model';
import { hasMigration161, pinPost, postIdsWithText, postWithText, publishClubPost } from '@/lib/publish/server';
import { packFeedAudienceOn } from '@/lib/feed/audience';
import { PEOPLE_NEED_PUSH, peopleNeedPush, reachAnswer } from '@/lib/publish/reach';
import { MIGRATION_161, pinUntil, readPinChoice } from '@/lib/publish/pin';

export const dynamic = 'force-dynamic';

/** Publish a club message (לפרסם › הודעה): one feed post, plus an optional push sent now or at scheduleAt. */
// POST { text, imageUrl?, audience: { mode: all|groups|people, groupIds?, athleteIds? }, scheduleAt?, push, pin?, pinDate? }
//   -> { feedItemId? , notifications: n, sent }
//
// "לפרסם › הודעה" (mockup publish, C1). With the push: one scheduled_notifications row per
// audience target (everyone / each pack / each person), sent now or at `scheduleAt`, and the
// one feed post publishAnnouncement leaves (it folds the same text into one post). Without
// the push: the feed post alone, now. To named people that post would be the whole club's, so
// without the push it is refused (400 `people_need_push`) and nothing is published.
// The answer says who can see the post: `visibleTo` + a Hebrew `notice` when it is wider than the packs picked.
export async function POST(request: Request) {
  // Approvers as before; a messages publisher too; "באישור" keeps it as a draft (lib/access/publish-gate).
  const g = await publishGate(request, 'messages', '/api/admin/publish/message', (u) => !!u.canApprove,
    (body) => (peopleNeedPush(body) ? NextResponse.json(PEOPLE_NEED_PUSH, { status: 400 }) : null));
  if (g.denied) return g.denied;
  const email = g.user.email ?? '';
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const text = typeof b?.text === 'string' ? b.text.trim().slice(0, 2000) : '';
  if (!text) return NextResponse.json({ error: 'text required' }, { status: 400 });
  const audience = readAudience(b?.audience);
  if (!audience) return NextResponse.json({ error: 'bad audience' }, { status: 400 });
  if (peopleNeedPush(b)) return NextResponse.json(PEOPLE_NEED_PUSH, { status: 400 });
  const imageUrl = typeof b?.imageUrl === 'string' && /^https:\/\//.test(b.imageUrl) ? b.imageUrl : null;
  const scheduleAt = typeof b?.scheduleAt === 'string' && !Number.isNaN(Date.parse(b.scheduleAt)) && Date.parse(b.scheduleAt) > Date.now() + 60000
    ? new Date(b.scheduleAt).toISOString() : null;
  const db = createServerClient();
  // In the week's log: a Saturday's message is the coming week's; a scheduled one, its day's week (lib/week-setup, 10-24).
  const logMessage = () => logWeek(db, scheduleAt ? weekOfAction(israelParts(scheduleAt).date) : weekOfAction(israelToday()),
    { athleteId: g.user.athleteId ?? null, name: g.user.name ?? '' }, 'message', 'message_sent', text.split('\n')[0].slice(0, 60));
  // "נעוץ בראש הפיד" (161). Not for a scheduled message: its post does not exist yet.
  const pin = scheduleAt ? null : pinUntil(readPinChoice(b?.pin), new Date(), { date: typeof b?.pinDate === 'string' ? b.pinDate : null });
  // The rows this request inserted that are still 'scheduled'. If the request fails, they go:
  // the coach sees "the publish failed" and retries, and a left-over 'scheduled' row would be
  // sent by cron/notifications a minute later too, so members got the push twice (14.12 report).
  const pending = new Set<string>();
  try {
    if (pin && !(await hasMigration161(db))) return NextResponse.json({ error: MIGRATION_161 }, { status: 409 });
    // T121 (flag pack_feed_audience): a message to packs is one pack-only post per pack.
    const packPosts = audience.mode === 'groups' && (await packFeedAudienceOn(db));
    // FU1: every pack's copy carries this send's id, so staff see the message once (lib/feed/audience oncePerMessage).
    const messageId = packPosts ? randomUUID() : null;
    const reach = reachAnswer(audienceTargets(audience)[0]?.audience_type, packPosts);
    if (b?.push === false) {
      const media = imageUrl ? [{ path: '', url: imageUrl, w: null, h: null }] : [];
      const ids = packPosts
        ? await Promise.all(audienceTargets(audience).map((t) => publishClubPost(db, { body: text, media, payload: { message: true, messageId }, audienceGroupId: t.audience_id })))
        : [await publishClubPost(db, { body: text, media, payload: { message: true } })];
      if (pin) for (const id of ids) if (id) await pinPost(db, id, pin);
      await logMessage();
      return NextResponse.json({ feedItemId: ids[0] ?? null, notifications: 0, sent: 0, ...reach });
    }
    const { title, body } = splitMessage(text);
    let sent = 0; let rows = 0;
    for (const t of audienceTargets(audience)) {
      const row = {
        kind: 'custom', title_he: title, body_he: body, url: '/feed', image_url: imageUrl,
        audience_type: t.audience_type, audience_id: t.audience_id,
        schedule_type: scheduleAt ? 'once_at' : 'now', scheduled_at: scheduleAt,
        // Send-now: no next_run_at, so cron/notifications can't send it again while this request does.
        next_run_at: scheduleAt ?? null, status: 'scheduled', created_by: email,
      };
      const { data: created, error } = await db.from('scheduled_notifications').insert(row).select().single();
      if (error) throw error;
      pending.add(created.id);
      rows++;
      if (scheduleAt) continue; // cron/notifications sends it and posts it then
      const push = () => ({
        title, body, url: row.url, tag: `notif-${created.id}`, category: 'news' as const,
        ...(imageUrl ? { icon: imageUrl, image: imageUrl } : {}),
      });
      // notif_unified_senders (d0112): same audience row, same resolve, same push.
      const r = (await unifiedSendersOn())
        ? await sendNotification('custom', { audience: row.audience_type, id: row.audience_id }, { push })
        : await legacyPush.localized(await resolveAudience(row.audience_type, row.audience_id), push);
      sent += r.sent;
      const marked = await db.from('scheduled_notifications').update({ status: 'sent', last_sent_at: new Date().toISOString(), sent_count: r.sent }).eq('id', created.id);
      if (marked.error) throw marked.error;
      pending.delete(created.id);
      await publishAnnouncement(db, { ...created, message_id: messageId, pack_only: packPosts });
    }
    if (pin && packPosts) { for (const id of await postIdsWithText(db, text)) await pinPost(db, id, pin); }
    else if (pin) { const id = await postWithText(db, text); if (id) await pinPost(db, id, pin); }
    await logMessage();
    return NextResponse.json({ notifications: rows, sent, scheduled: !!scheduleAt, ...reach });
  } catch (err) {
    console.error('[publish/message] failed:', err);
    await dropPending(db, [...pending]);
    return NextResponse.json({ error: 'Failed to publish' }, { status: 500 });
  }
}

/**
 * Deletes a failed request's still-'scheduled' rows so cron/notifications never sends them.
 * The table has no 'failed' state (027: draft | scheduled | sent | cancelled, + 'silent'), and
 * 'cancelled' would read in the Notification Center as a staff cancel. Only rows still
 * 'scheduled' match, so one the cron already claimed is left alone.
 */
async function dropPending(db: ReturnType<typeof createServerClient>, ids: string[]) {
  if (ids.length === 0) return;
  const { error } = await db.from('scheduled_notifications').delete().in('id', ids).eq('status', 'scheduled');
  if (error) console.error('[publish/message] could not drop the failed rows:', ids, error);
}
