/**
 * T121: a coach's message to one pack (דבוקה) — a feed post whose audience is that pack's group.
 *
 * ── The row ─────────────────────────────────────────────────────────────────────
 * A pack post is an ordinary club post (`type = 'announcement'`, author null) with
 *   payload.audienceGroupId = <groups.id>,  group_id = <same>,  visibility = 'group'.
 * The PAYLOAD key is the one every read checks: no row written before T121 has it, so the
 * rule below can never hide an old post. `group_id` is set too, which the inbox's club-posts
 * half already filters on (api/notifications/inbox mergeClubPosts), so that path needs nothing.
 *
 * ── Who reads it ────────────────────────────────────────────────────────────────
 * Members of that pack, staff, and the author. Everyone else gets nothing: the row is dropped
 * on the SERVER, before projection, on every read path (feed list incl. ?athlete=, single
 * item, pinned, celebrations, comments, likes, like/comment writes). Fails closed: a caller
 * with no group sees no pack's post.
 *
 * ── The flag ────────────────────────────────────────────────────────────────────
 * `pack_feed_audience` (club scope, default off) decides only whether a pack message is WRITTEN
 * as a pack post. Off = the old behaviour: a message to a pack also lands on the club-wide feed.
 * The read rule is NOT behind the flag, so switching the flag back off never exposes a pack
 * post that was written while it was on.
 *
 * ── One message, several packs (FU1) ────────────────────────────────────────────
 * A message sent to packs 1, 2 and 3 is three posts, one per pack — each pack reads only its own.
 * Staff read all three, so their feed shows it ONCE: `oncePerMessage` keeps the first (newest)
 * copy per originating message. The key is `payload.messageId` (one id per send, written on every
 * copy by POST /api/admin/publish/message); a pack post without one (a scheduled send, which the
 * cron posts one row at a time in the same tick, or a post from before FU1) falls back to its text
 * + occurred_at. Members are untouched: they only ever have their own pack's copy.
 */
import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { onlyMeCardHidden } from '@/lib/feed/only-me';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;

export const PACK_FEED_AUDIENCE_FEATURE = 'pack_feed_audience' as const;

/** Is the club writing pack messages as pack-only posts? Club scope; a failed read is OFF (the old behaviour). */
export async function packFeedAudienceOn(db?: Db): Promise<boolean> {
  try {
    const { rows, failed } = await readEnablementRows([PACK_FEED_AUDIENCE_FEATURE], db as never);
    if (failed) return false;
    return resolveClubScope(PACK_FEED_AUDIENCE_FEATURE, rows ?? []);
  } catch {
    return false;
  }
}

/** The columns a pack post is written with, merged into a feed_items insert. */
export function packAudienceColumns(groupId: string): { group_id: string; visibility: 'group' } {
  return { group_id: groupId, visibility: 'group' };
}

/** Who is asking — the fields of a SessionUser this needs. */
export interface AudienceViewer {
  athleteId: string | null;
  groupId: string | null;
  isStaff: boolean;
  isSuperUser?: boolean;
}

/** The pack a row is addressed to, or null for a club-wide row. */
export function audienceGroupOf(payload: unknown): string | null {
  const v = (payload as { audienceGroupId?: unknown } | null | undefined)?.audienceGroupId;
  return typeof v === 'string' && v ? v : null;
}

/** The row's own visibility column (migration 047): 'club' | 'group' | 'private'. */
export interface AudienceRow {
  payload?: unknown;
  author_athlete_id?: string | null;
  visibility?: unknown;
  activity_id?: string | null;
}

/**
 * May this viewer see this row?
 * - A run the author marked "רק אני" (`visibility = 'private'`, PATCH /api/feed/items/[id]): the
 *   author, staff and the super user only (ROLE-AUDIT S2). Before this the column was written
 *   and never read, so a private run still reached every member.
 * - Pack rows: the pack, staff, the author.
 * - Club-wide rows: everyone.
 * A row read without the column (`visibility` undefined) keeps the old answer.
 */
export function visibleToViewer(row: AudienceRow, viewer: AudienceViewer): boolean {
  const own = !!viewer.athleteId && !!row.author_athlete_id && row.author_athlete_id === viewer.athleteId;
  if (row.visibility === 'private') return own || !!viewer.isStaff || !!viewer.isSuperUser;
  const pack = audienceGroupOf(row.payload);
  if (!pack) return true;
  if (viewer.isStaff || viewer.isSuperUser) return true;
  if (own) return true;
  return !!viewer.groupId && viewer.groupId === pack;
}

/** The originating message of a pack post, or null for a row that is not a pack post. */
export function packMessageKey(row: { payload?: unknown; body?: unknown; occurred_at?: unknown }): string | null {
  if (!audienceGroupOf(row.payload)) return null;
  const id = (row.payload as { messageId?: unknown } | null | undefined)?.messageId;
  if (typeof id === 'string' && id) return `m:${id}`;
  return typeof row.body === 'string' && typeof row.occurred_at === 'string' ? `t:${row.occurred_at}|${row.body}` : null;
}

/** Staff/super: one copy per multi-pack message (the first in order). Anyone else: the rows as they are. */
export function oncePerMessage<T extends { payload?: unknown; body?: unknown; occurred_at?: unknown }>(
  rows: T[],
  viewer: AudienceViewer,
): T[] {
  if (!viewer.isStaff && !viewer.isSuperUser) return rows;
  const seen = new Set<string>();
  return rows.filter((r) => {
    const key = packMessageKey(r);
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The rows of a page this viewer may see. */
export function withoutOtherPacks<T extends AudienceRow>(
  rows: T[],
  viewer: AudienceViewer,
): T[] {
  return rows.filter((r) => visibleToViewer(r, viewer));
}

/**
 * For routes keyed by an item id that never read the item itself (comments, likes): is this
 * item one the viewer may not see? A missing item is not "hidden" (the route keeps its own
 * answer for that); a failed read is hidden — fail closed.
 */
export async function itemHiddenByAudience(db: Db, itemId: string, viewer: AudienceViewer): Promise<boolean> {
  try {
    const { data, error } = await db.from('feed_items').select('payload, author_athlete_id, visibility, activity_id').eq('id', itemId).maybeSingle();
    if (error) return true;
    if (!data) return false;
    return !visibleToViewer(data as AudienceRow, viewer) || (await onlyMeCardHidden(db, viewer, data as AudienceRow));
  } catch {
    return true;
  }
}
