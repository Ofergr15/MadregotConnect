/**
 * The producer for `feed_items.type = 'announcement'`.
 *
 * The card, the filter chip and the Profile screen's עידכונים deck were all built
 * for this type and nothing ever wrote a row — so `GET /api/feed?types=announcement`
 * has always come back empty and the deck simply never rendered. Meanwhile the club
 * *does* broadcast: an admin composes a message in the notification centre and it
 * goes out as a push, seen once and then gone.
 *
 * This makes the broadcast leave a trace. The same message an admin already sends
 * now also lands in the feed, where a member who had their phone face-down can still
 * find it, and where the deck has something to show.
 *
 * ── What is deliberately NOT produced ────────────────────────────────────────────
 *  - **Recurring notifications.** "אימון קבוצתי מחר ב-18:00" every Monday is a
 *    reminder, not news; posting it weekly would turn the feed into a nag and train
 *    people to scroll past the one announcement that mattered.
 *  - **Non-`custom` kinds.** The other rows in `scheduled_notifications` are system
 *    reminders the app generates about you, not messages from the staff.
 *
 * ── Language ────────────────────────────────────────────────────────────────────
 * `feed_items.body` is one string and the projection ships it as-is, so a bilingual
 * card would need a payload contract and a render change on both consumers. The
 * Hebrew copy is stored, which is the club's default locale and the only field the
 * compose form requires. The English text the admin may have filled in still lives on
 * the `scheduled_notifications` row, and `payload.notificationId` below is the join
 * back to it — so making the card bilingual later needs no migration and loses
 * nothing in the meantime.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isTrackAudience } from '@/lib/academy/track-audience';
import { packAudienceColumns, packFeedAudienceOn } from './audience';
import { errorCode } from '@/lib/errors/swallowed';

/** The subset of a `scheduled_notifications` row this needs. */
export interface AnnouncementSource {
  id: string;
  kind?: string | null;
  schedule_type?: string | null;
  title_he?: string | null;
  body_he?: string | null;
  /** The push's picture (POST /api/admin/notifications/image) — the feed card shows it too. */
  image_url?: string | null;
  /** Who it went to. The feed is the whole club's, so a push to one person never posts there. */
  audience_type?: string | null;
  /** The pack (audience_type 'group') or person it went to. */
  audience_id?: string | null;
  /** FU1: one id per send, shared by every pack's copy, so staff see a multi-pack message once. */
  message_id?: string | null;
  /** The caller already read `pack_feed_audience` and told the sender: the post is written the way they were told. */
  pack_only?: boolean;
}

/** Whether a broadcast is the kind of thing that belongs in the feed at all. */
export function isFeedWorthyAnnouncement(n: AnnouncementSource): boolean {
  // A push to one person is theirs: posting it to the club's feed published his
  // private release rehearsal to everyone (2026-10-18).
  if (n.audience_type === 'athlete') return false;
  // Nor what went to one track of the academy: the feed has no post that only they can see.
  if (isTrackAudience(n.audience_type)) return false;
  return (n.kind ?? 'custom') === 'custom' && n.schedule_type !== 'recurring';
}

/**
 * Publishes one broadcast to the feed. Never throws — a feed row is a nice-to-have
 * next to actually delivering the push, and must not fail the send that produced it.
 *
 * Authored by nobody: `author_athlete_id` stays null, which the projection renders
 * as "Madregot". An announcement is from the club, not from whichever admin happened
 * to be holding the phone.
 */
export async function publishAnnouncement(
  supabase: SupabaseClient,
  n: AnnouncementSource,
  occurredAt: string = new Date().toISOString(),
): Promise<void> {
  if (!isFeedWorthyAnnouncement(n)) return;

  const title = n.title_he?.trim() || '';
  const body = n.body_he?.trim() || '';
  // The push shows title and body as two lines; the card has one text block, so
  // they are joined the same way they read on the lock screen.
  const text = [title, body].filter(Boolean).join('\n');
  if (!text) return;

  try {
    // T121 (flag pack_feed_audience): a message to one pack is that pack's post, not the club's.
    const packId = n.audience_type === 'group' && n.audience_id && (n.pack_only ?? (await packFeedAudienceOn(supabase as never)))
      ? n.audience_id : null;
    // A cron tick that died after sending but before marking the row `sent` would
    // otherwise post the same announcement twice.
    const { data: existing } = await supabase
      .from('feed_items')
      .select('id')
      .eq('type', 'announcement')
      .eq('payload->>notificationId', n.id)
      .maybeSingle();
    if (existing) return;
    // One message sent to several packs or people is one row per audience (lib/publish), but
    // ONE post: the same text from the club in the last ten minutes is that post already.
    // A pack post folds only into the same pack's twin (T121) — folding pack 2's copy into
    // pack 1's post would hide it from pack 2 — and a club-wide post never into a pack's.
    const twinQuery = supabase
      .from('feed_items')
      .select('id')
      .eq('type', 'announcement')
      .is('author_athlete_id', null)
      .eq('body', text)
      .gte('occurred_at', new Date(Date.parse(occurredAt) - 10 * 60 * 1000).toISOString());
    const { data: twin } = await (packId
      ? twinQuery.eq('payload->>audienceGroupId', packId)
      : twinQuery.is('payload->>audienceGroupId', null)
    ).limit(1);
    if ((twin || []).length) return;

    const { error } = await supabase.from('feed_items').insert({
      type: 'announcement',
      author_athlete_id: null,
      body: text,
      ...(n.image_url ? { media: [{ path: '', url: n.image_url, w: null, h: null }] } : {}),
      payload: { notificationId: n.id, ...(packId ? { audienceGroupId: packId, ...(n.message_id ? { messageId: n.message_id } : {}) } : {}) },
      ...(packId ? packAudienceColumns(packId) : {}),
      occurred_at: occurredAt,
    });
    if (error) console.warn(`publishAnnouncement ${n.id} failed:`, error.message);
  } catch (err) {
    console.warn(`publishAnnouncement ${n.id} failed:`, errorCode(err));
  }
}
