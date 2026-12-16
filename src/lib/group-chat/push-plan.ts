// Group chat push payloads (task 219): ONE decision for "who is pushed about this message, and
// with what" — used by the send route (POST /api/group-chat/messages) and by the staff dry run
// (POST /api/group-chat/push-preview), so the preview can never drift from what a send does.
//
// Routing is main's (b27, lib/group-chat/logic routeGroupPush) — the planner only adds blocks and
// the dry-run report on top. Per room member other than the author:
//   1. They blocked the author                 → nothing (a block is private; never shown to staff by id).
//   2. They muted this group's chat            → nothing — a mute is a mute, a mention included.
//   3. The message @mentions them              → one 'group_chat_mention' push INSTEAD of the plain one.
//   4. Otherwise                               → one 'group_chat_message' push.
// A plain message goes out on the group's banner tag, so a burst replaces one banner instead of
// stacking; a mention has its own banner (main, #252) so the next message in the burst can't replace the tag.
// Every push goes out under `category` — `teammates`, or the chat's own `group_chat` switch while
// group_chat_notif_kind is on (notif-kind.ts) — so the recipient's own notification prefs (and the
// staff-quiet default) still apply downstream in sendPushDetailed. The planner doesn't second-guess
// them; it only carries the category, for the send and the dry run alike.
//
// Pure; the reads (mutes, blocks, the flag) live in the routes.
import type { PushCategory } from '@/lib/notifications/prefs';
import { groupChatTag, groupChatUrl, mentionDisplayText, mentionedIds, pushRecipients, routeGroupPush } from './logic';

export type ChatPushKind = 'group_chat_message' | 'group_chat_mention';
export type ChatSkipReason = 'muted' | 'blocked_author';

export interface ChatPushEntry {
  athleteId: string;
  kind: ChatPushKind;
  tag: string;
  url: string;
  category: PushCategory;
}

export interface ChatPushPlan {
  send: ChatPushEntry[];
  skipped: Array<{ athleteId: string; reason: ChatSkipReason }>;
  /** The text every push shows: mention tokens rendered as @Name (main's mentionDisplayText); the copy clips it. */
  preview: string;
}

export function planGroupChatPush(input: {
  groupId: string;
  authorId: string;
  members: readonly string[];
  text: string;
  /** Recipients who muted this chat right now (group_chat_mutes via mutes.chatExclusions: b27 endless + timed). */
  muted: ReadonlySet<string>;
  /** Recipients who blocked the author (athlete_blocks). */
  blockedAuthor: ReadonlySet<string>;
  /** The switch that governs the push (groupChatPushCategory). Absent = `teammates`, the flag-off answer. */
  category?: PushCategory;
}): ChatPushPlan {
  const category = input.category ?? 'teammates';
  const room = pushRecipients(input.members, input.authorId);
  const plan: ChatPushPlan = { send: [], skipped: [], preview: mentionDisplayText(input.text) };
  const out = new Set<string>();
  for (const id of room) {
    if (input.blockedAuthor.has(id)) { plan.skipped.push({ athleteId: id, reason: 'blocked_author' }); out.add(id); continue; }
    if (input.muted.has(id)) { plan.skipped.push({ athleteId: id, reason: 'muted' }); out.add(id); }
  }
  // main's routing; a token naming someone outside the room (or the author) is ignored by mentionedIds/pushRecipients.
  const routes = routeGroupPush(input.members, input.authorId, out, mentionedIds(input.text, input.members));
  const url = groupChatUrl(input.groupId);
  const tag = groupChatTag(input.groupId);
  const byId = new Map<string, ChatPushKind>([
    ...routes.mention.map((id) => [id, 'group_chat_mention'] as const),
    ...routes.message.map((id) => [id, 'group_chat_message'] as const),
  ]);
  for (const id of room) {
    const kind = byId.get(id);
    if (kind) plan.send.push({ athleteId: id, kind, tag: kind === 'group_chat_mention' ? `${tag}-mention-${id}` : tag, url, category });
  }
  return plan;
}
