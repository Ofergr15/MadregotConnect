import type { SupabaseClient } from '@supabase/supabase-js';
import { chatExclusions } from './mutes';
import { planGroupChatPush, type ChatPushEntry, type ChatPushPlan } from './push-plan';
import { groupChatMentionCopy, groupChatMessageCopy } from '@/lib/notifications/copy';
import type { NotificationLocale } from '@/lib/notifications/locale';

/**
 * Which of `recipients` blocked `authorId` (migration 203). Fails OPEN — no table, a failed
 * read → nobody — the same way the feed's block filter does, so an unapplied migration never
 * silences a chat.
 */
export async function recipientsWhoBlockedAuthor(
  db: SupabaseClient, authorId: string, recipients: readonly string[],
): Promise<Set<string>> {
  if (!recipients.length) return new Set();
  try {
    const { data, error } = await db.from('athlete_blocks').select('blocker_athlete_id')
      .eq('blocked_athlete_id', authorId).in('blocker_athlete_id', [...recipients]);
    if (error) return new Set();
    return new Set(((data || []) as Array<{ blocker_athlete_id: string }>).map((r) => r.blocker_athlete_id));
  } catch {
    return new Set();
  }
}

/** Reads mutes + blocks and plans the pushes for one message. `members` = the room (left members already out). */
export async function loadGroupChatPushPlan(
  db: SupabaseClient, p: { groupId: string; authorId: string; members: readonly string[]; text: string; muted?: ReadonlySet<string> },
): Promise<ChatPushPlan> {
  const others = p.members.filter((id) => id !== p.authorId);
  // Mutes: one read of group_chat_mutes (#305's endless b27 mutes + task 220's timed ones, fails open),
  // skipped when the caller already has them from its own chatExclusions read.
  const [muted, blockedAuthor] = await Promise.all([
    p.muted ? Promise.resolve(p.muted) : chatExclusions(db, p.groupId, others).then((x) => x.muted),
    recipientsWhoBlockedAuthor(db, p.authorId, others),
  ]);
  return planGroupChatPush({ ...p, muted, blockedAuthor });
}

/** The localized copy for one planned push — the send and the dry run both use this. */
export function chatPushCopy(
  entry: Pick<ChatPushEntry, 'kind'>, locale: NotificationLocale,
  ctx: { authorName: string | null; groupName: string; preview: string },
): { title: string; body: string } {
  const copyOf = entry.kind === 'group_chat_mention' ? groupChatMentionCopy : groupChatMessageCopy;
  return copyOf(locale, { name: ctx.authorName, group: ctx.groupName, text: ctx.preview });
}
