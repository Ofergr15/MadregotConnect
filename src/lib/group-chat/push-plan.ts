// Group chat push payloads (task 219): ONE decision for "who is pushed about this message, and
// with what" — used by the send route (POST /api/group-chat/messages) and by the staff dry run
// (POST /api/group-chat/push-preview), so the preview can never drift from what a send does.
//
// Rules, per room member other than the author:
//   1. They blocked the author                 → nothing (a block is private; never shown to staff by id).
//   2. The message @mentions them              → one 'mention' push, its own banner tag, INSTEAD of the
//                                                plain message push — and it reaches them even in a
//                                                muted chat (WhatsApp's rule: a tag is meant for you).
//   3. They muted this group's chat (task 220) → nothing.
//   4. Otherwise                               → one 'group_chat_message' push on the group's banner tag,
//                                                so a burst replaces one banner instead of stacking.
// Every push goes out under the `teammates` category, so the recipient's own notification prefs
// (and the staff-quiet default) still apply downstream in sendPushDetailed — the planner doesn't
// second-guess them, it only reports them in the dry run.
//
// Pure; the reads (mutes, blocks) live in the routes.
import { pushRecipients, groupChatTag, groupChatUrl } from './logic';
import { renderMentionSegments, uniqueMentionedAthleteIds } from '@/lib/feed/mentions';

export type ChatPushKind = 'group_chat_message' | 'mention';
export type ChatSkipReason = 'muted' | 'blocked_author';

export interface ChatPushEntry {
  athleteId: string;
  kind: ChatPushKind;
  tag: string;
  url: string;
  category: 'teammates';
}

export interface ChatPushPlan {
  send: ChatPushEntry[];
  skipped: Array<{ athleteId: string; reason: ChatSkipReason }>;
  /** The body every push carries: mention tokens rendered as @Name, whitespace collapsed, clipped. */
  preview: string;
}

export const CHAT_PUSH_PREVIEW_MAX = 90;

/** `@[Name](uuid)` → `@Name`, whitespace collapsed, clipped — a lock screen never shows a raw token. */
export function chatPushPreview(text: string, max = CHAT_PUSH_PREVIEW_MAX): string {
  const plain = renderMentionSegments(text)
    .map((s) => (s.type === 'mention' ? `@${s.name}` : s.content)).join('')
    .trim().replace(/\s+/g, ' ');
  return plain.length > max ? `${plain.slice(0, max)}…` : plain;
}

/** The mention banner: one per (group, recipient), so the next message in the burst can't replace it. */
export const groupChatMentionTag = (groupId: string, athleteId: string) => `${groupChatTag(groupId)}-mention-${athleteId}`;

export function planGroupChatPush(input: {
  groupId: string;
  authorId: string;
  members: readonly string[];
  text: string;
  /** Recipients who muted this chat right now (lib/group-chat/settings chatExclusions). */
  muted: ReadonlySet<string>;
  /** Recipients who blocked the author (athlete_blocks). */
  blockedAuthor: ReadonlySet<string>;
}): ChatPushPlan {
  const room = pushRecipients(input.members, input.authorId);
  const inRoom = new Set(room);
  // A token naming someone outside the room is ignored: they can't open the chat the push leads to.
  const tagged = new Set(uniqueMentionedAthleteIds(input.text, input.authorId).filter((id) => inRoom.has(id)));
  const url = groupChatUrl(input.groupId);
  const plan: ChatPushPlan = { send: [], skipped: [], preview: chatPushPreview(input.text) };
  for (const id of room) {
    if (input.blockedAuthor.has(id)) { plan.skipped.push({ athleteId: id, reason: 'blocked_author' }); continue; }
    if (tagged.has(id)) {
      plan.send.push({ athleteId: id, kind: 'mention', tag: groupChatMentionTag(input.groupId, id), url, category: 'teammates' });
      continue;
    }
    if (input.muted.has(id)) { plan.skipped.push({ athleteId: id, reason: 'muted' }); continue; }
    plan.send.push({ athleteId: id, kind: 'group_chat_message', tag: groupChatTag(input.groupId), url, category: 'teammates' });
  }
  return plan;
}
