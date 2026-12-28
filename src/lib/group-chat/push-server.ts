import { sendApprovalOn } from '@/lib/notifications/send-approval';
import { heldRoles, holdsStaffRole } from '@/lib/auth/roles';
import { errorCode } from '@/lib/errors/swallowed';
import type { SupabaseClient } from '@supabase/supabase-js';
import { chatExclusions } from './mutes';
import { planGroupChatPush, type ChatPushEntry, type ChatPushPlan } from './push-plan';
import { groupChatMentionCopy, groupChatMessageCopy } from '@/lib/notifications/copy';
import type { NotificationLocale } from '@/lib/notifications/locale';
import { notifyAthlete } from '@/lib/push';
import type { PushCategory } from '@/lib/notifications/prefs';
import { groupChatKindOn, groupChatPushCategory } from './notif-kind';
import { havePackChat } from './switch';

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

/**
 * Reads mutes + blocks and plans the pushes for one message. `members` = the room (left members already out). Only
 * people who have the pack chat are pushed: to anybody else it is a banner that opens nothing. Not read = it throws, and nobody is.
 */
export async function loadGroupChatPushPlan(
  db: SupabaseClient, p: { groupId: string; authorId: string; members: readonly string[]; text: string; muted?: ReadonlySet<string>; category?: PushCategory },
): Promise<ChatPushPlan> {
  const having = await havePackChat(db, p.members.filter((id) => id !== p.authorId));
  const members = p.members.filter((id) => id === p.authorId || having.has(id));
  const others = members.filter((id) => id !== p.authorId);
  // Mutes: one read of group_chat_mutes (#305's endless b27 mutes + task 220's timed ones, fails open),
  // skipped when the caller already has them from its own chatExclusions read.
  const [muted, blockedAuthor] = await Promise.all([
    p.muted ? Promise.resolve(p.muted) : chatExclusions(db, p.groupId, others).then((x) => x.muted),
    recipientsWhoBlockedAuthor(db, p.authorId, others),
  ]);
  return planGroupChatPush({ ...p, members, muted, blockedAuthor });
}

/** The localized copy for one planned push — the send and the dry run both use this. */
export function chatPushCopy(
  entry: Pick<ChatPushEntry, 'kind'>, locale: NotificationLocale,
  ctx: { authorName: string | null; groupName: string; preview: string },
): { title: string; body: string } {
  const copyOf = entry.kind === 'group_chat_mention' ? groupChatMentionCopy : groupChatMessageCopy;
  return copyOf(locale, { name: ctx.authorName, group: ctx.groupName, text: ctx.preview });
}

/**
 * Item 142: a message by the staff in a pack's chat is a send to a group, so its push waits for the owner's approval. The message
 * itself is in the chat at once. Who wrote it is read only while the switch is on; not read = as staff.
 */
async function staffWaits(db: SupabaseClient, authorId: string): Promise<boolean> {
  try {
    if (!(await sendApprovalOn())) return false;
    const { data, error } = await db.from('athletes').select('role, extra_roles').eq('id', authorId).maybeSingle();
    const a = data as { role?: string | null; extra_roles?: unknown } | null;
    return !!error || holdsStaffRole(heldRoles(a?.role, a?.extra_roles));
  } catch { return true; }
}

/**
 * Push the room about one message the author just sent: the one fan-out for a text message
 * (POST /api/group-chat/messages) and a photo (POST /api/group-chat/photos), so both follow the
 * same plan — mute, block and @mention routing, url, kind, tag — and the same S2 category
 * (`group_chat_notif_kind` on = `group_chat`, off or a failed read = `teammates`).
 * `emptyPreview` is the body when the text is empty (a photo without a caption). Never throws:
 * the message is in the chat already, a failed push must not fail the send.
 */
export async function pushGroupChatMessage(
  db: SupabaseClient,
  p: { groupId: string; authorId: string; members: readonly string[]; text: string; muted?: ReadonlySet<string>; emptyPreview?: string },
): Promise<void> {
  try {
    const [{ data: author }, { data: group }, ownChannel] = await Promise.all([
      db.from('athletes').select('name').eq('id', p.authorId).maybeSingle(),
      db.from('groups').select('name').eq('id', p.groupId).maybeSingle(),
      groupChatKindOn(db),
    ]);
    const plan = await loadGroupChatPushPlan(db, { ...p, category: groupChatPushCategory(ownChannel) });
    const ctx = {
      authorName: (author as { name?: string | null } | null)?.name ?? null,
      groupName: (group as { name?: string | null } | null)?.name || '',
      preview: plan.preview || p.emptyPreview || '',
    };
    const byStaff = await staffWaits(db, p.authorId);
    await Promise.all(plan.send.map(async (entry) => {
      try {
        await notifyAthlete({
          athleteId: entry.athleteId,
          kind: entry.kind,
          actorAthleteId: p.authorId,
          copy: (locale) => chatPushCopy(entry, locale, ctx),
          url: entry.url,
          tag: entry.tag,
          category: entry.category,
          ...(byStaff && entry.kind === 'group_chat_message' ? { groupSend: true } : {}),
        });
      } catch (e) {
        console.error('group chat notification failed:', e);
      }
    }));
  } catch (e) {
    console.error('group chat push fan-out failed:', e);
  }
}
