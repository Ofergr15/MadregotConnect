import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parseJsonBody } from '@/lib/api/parse-body';
import { createServerClient } from '@/lib/supabase/server';
import { guardChatChange } from '@/lib/group-chat/change-guard';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { getStreamServerClient, CHANNEL_TYPE } from '@/lib/stream/server';
import { notifyAthlete } from '@/lib/push';
import { groupChatMentionCopy, groupChatMessageCopy } from '@/lib/notifications/copy';
import { recipientsWhoBlocked } from '@/lib/moderation/blocks';
import { ensureGroupChannel, groupChannelId, groupChatMembers } from '@/lib/group-chat/server';
import { chatExclusions } from '@/lib/group-chat/mutes';
import {
  cleanClientId, cleanText, groupChatTag, groupChatUrl, mayDelete, mayEdit, mayEnter, mentionDisplayText, mentionedIds,
  routeGroupPush,
} from '@/lib/group-chat/logic';
import { internalErrorBody } from '@/lib/api-error';
import { groupChatKindOn, groupChatPushCategory } from '@/lib/group-chat/notif-kind';

export const dynamic = 'force-dynamic';

const ChatBody = z.looseObject({
  groupId: z.string().optional(),
  messageId: z.string().optional(),
  text: z.string().optional(),
  id: z.string().nullish(),
  quotedMessageId: z.string().nullish(),
});

/**
 * /api/group-chat/messages — say, edit or delete something in a group's chat.
 *
 * Sending goes through here rather than straight to Stream for the same reason as the academy
 * thread: a message that never touches the app can't push anybody, and a group chat that pushes
 * nothing is quieter than the WhatsApp group it replaces. Realtime delivery is still Stream's.
 */

async function gate(caller: VerifiedCaller, groupId: string) {
  if (!groupId) return { error: NextResponse.json({ error: 'groupId required', code: 'bad_request' }, { status: 400 }) };
  const db = createServerClient();
  const roster = await groupChatMembers(db, groupId);
  if (!roster) return { error: NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 }) };
  if (!mayEnter(caller, roster.ids)) return { error: NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 }) };
  // Task 220: who left the chat is out of the room (and never re-added to Stream below);
  // who muted it stays in, but is skipped by the push. One read of group_chat_mutes; fails open.
  const { muted, left } = await chatExclusions(db, groupId, roster.ids);
  if (caller.athleteId && left.has(caller.athleteId)) {
    return { error: NextResponse.json({ error: 'left this chat', left: true, code: 'forbidden' }, { status: 403 }) };
  }
  const room = roster.ids.filter((id) => !left.has(id));
  return { db, roster: { ...roster, ids: room }, members: room, muted };
}

/** The message, only if it belongs to this group's channel (an id from another chat is a 404 here). */
async function messageIn(groupId: string, messageId: string) {
  const stream = getStreamServerClient();
  try {
    const { message } = await stream.getMessage(messageId);
    if (!message || message.cid !== `${CHANNEL_TYPE}:${groupChannelId(groupId)}`) return { stream, message: null };
    return { stream, message };
  } catch {
    return { stream, message: null };
  }
}

/** POST {groupId, text, id?, quotedMessageId?} → {ok, id}. A resend of the same client id is a no-op. */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.athleteId) return NextResponse.json({ error: 'no athlete identity', code: 'forbidden' }, { status: 403 });
    const parsed = await parseJsonBody(request, ChatBody);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;
    const groupId = String(body?.groupId || '').trim();
    const text = cleanText(body?.text);
    if (!text) return NextResponse.json({ error: 'text empty or too long', code: 'bad_request' }, { status: 400 });
    const g = await gate(caller, groupId);
    if (g.error) return g.error;
    const { db, roster, members, muted } = g;

    const stream = getStreamServerClient();
    const { channel } = await ensureGroupChannel(stream, db, groupId, roster, caller.athleteId);
    const id = cleanClientId(body?.id);
    const quoted = cleanClientId(body?.quotedMessageId);
    // The server client bypasses Stream's permissions, so a quote from another channel (a private
    // academy thread, a pain report) would be copied into the group. Only this chat's messages.
    if (body?.quotedMessageId != null && body.quotedMessageId !== '') {
      if (!quoted || !(await messageIn(groupId, quoted)).message) {
        return NextResponse.json({ error: 'quoted message not in this chat', code: 'bad_request' }, { status: 400 });
      }
    }
    let sentId: string | null = id;
    try {
      const sent = await channel.sendMessage({
        ...(id ? { id } : {}), text, user_id: caller.athleteId, ...(quoted ? { quoted_message_id: quoted } : {}),
      } as Record<string, unknown>);
      sentId = sent?.message?.id ?? id;
    } catch (err) {
      // The outbox resent a message that already landed: it is there, so this is success,
      // and nobody is pushed twice.
      if (id && /already exists/i.test(String(err))) return NextResponse.json({ ok: true, id, duplicate: true });
      throw err;
    }

    const [{ data: author }, { data: group }, ownChannel] = await Promise.all([
      db.from('athletes').select('name').eq('id', caller.athleteId).maybeSingle(),
      db.from('groups').select('name').eq('id', groupId).maybeSingle(),
      // S2 (group_chat_notif_kind, default off): on = the chat's own `group_chat` switch governs
      // these pushes; off (or a failed read) = `teammates`, as always.
      groupChatKindOn(db),
    ]);
    const category = groupChatPushCategory(ownChannel);
    // Muted members get no push: an endless (b27, #305) or a still-running timed mute (task 220), both
    // in `muted` from the gate (one read of group_chat_mutes, fails open: a broken read pushes everyone).
    // @mentions: a mentioned member of THIS group gets the mention push instead of the plain one; a mute still wins.
    // Task 156: a tagged member who blocked the author gets neither push (fails open like the mute read).
    const routes = routeGroupPush(members, caller.athleteId, muted, mentionedIds(text, members));
    const blockers = routes.mention.length ? await recipientsWhoBlocked(db, caller.athleteId, routes.mention) : new Set<string>();
    const shown = mentionDisplayText(text);
    const sends = [
      ...routes.mention.filter((rid) => !blockers.has(rid)).map((rid) => ({
        // Its own banner: a tag must not be replaced by the next message in the burst.
        rid, kind: 'group_chat_mention', copyOf: groupChatMentionCopy, tag: `${groupChatTag(groupId)}-mention-${rid}`,
      })),
      ...routes.message.map((rid) => ({ rid, kind: 'group_chat_message', copyOf: groupChatMessageCopy, tag: groupChatTag(groupId) })),
    ];
    await Promise.all(sends.map(async ({ rid, kind, copyOf, tag }) => {
      try {
        await notifyAthlete({
          athleteId: rid,
          kind,
          actorAthleteId: caller.athleteId,
          copy: (locale) => copyOf(locale, { name: author?.name ?? null, group: group?.name || '', text: shown }),
          url: groupChatUrl(groupId),
          tag,
          category,
        });
      } catch (e) {
        // The message is in the chat already; a failed push must not fail the send.
        console.error('group chat notification failed:', e);
      }
    }));
    return NextResponse.json({ ok: true, id: sentId });
  } catch (err: unknown) {
    console.error('POST /api/group-chat/messages error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/** PATCH {groupId, messageId, text} — the author edits their own message, within 15 min (audited). Nobody is pushed. */
export async function PATCH(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const parsed = await parseJsonBody(request, ChatBody);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;
    const groupId = String(body?.groupId || '').trim();
    const messageId = String(body?.messageId || '').trim();
    const text = cleanText(body?.text);
    if (!messageId || !text) return NextResponse.json({ error: 'messageId and text required', code: 'bad_request' }, { status: 400 });
    const g = await gate(caller, groupId);
    if (g.error) return g.error;
    const { stream, message } = await messageIn(groupId, messageId);
    if (!message) return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
    // A deleted message is refused before the guard, so a refused edit writes no audit row.
    if (message.type === 'deleted' || message.deleted_at) return NextResponse.json({ error: 'message deleted', code: 'conflict' }, { status: 409 });
    const refused = await guardChatChange(g.db, { actor: caller, action: 'edit', groupId, message, newText: text });
    if (refused) return refused;
    if (!mayEdit(caller, message.user?.id)) return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
    // Partial: set text only. A full updateMessage({id,text}) wipes the quote and the attachments.
    await stream.partialUpdateMessage(messageId, { set: { text } }, caller.athleteId!);
    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    console.error('PATCH /api/group-chat/messages error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/** DELETE ?groupId=&messageId= — the author within 15 min, or staff at any age (audited). Soft delete: the bubble becomes "deleted" for everyone. */
export async function DELETE(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const { searchParams } = new URL(request.url);
    const groupId = (searchParams.get('groupId') || '').trim();
    const messageId = (searchParams.get('messageId') || '').trim();
    if (!messageId) return NextResponse.json({ error: 'messageId required', code: 'bad_request' }, { status: 400 });
    const g = await gate(caller, groupId);
    if (g.error) return g.error;
    const { stream, message } = await messageIn(groupId, messageId);
    if (!message) return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
    const refused = await guardChatChange(g.db, { actor: caller, action: 'delete', groupId, message });
    if (refused) return refused;
    if (!mayDelete(caller, message.user?.id)) return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
    await stream.deleteMessage(messageId);
    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    console.error('DELETE /api/group-chat/messages error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
