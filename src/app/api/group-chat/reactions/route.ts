import { chatAccess, denialBody } from '@/lib/group-chat/access';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parseJsonBody } from '@/lib/api/parse-body';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { getStreamServerClient, CHANNEL_TYPE } from '@/lib/stream/server';
import { groupChannelId } from '@/lib/group-chat/server';
import { isReactionType, type ReactionType } from '@/lib/group-chat/reactions';
import { internalErrorBody } from '@/lib/api-error';
import { isFeatureEnabled } from '@/lib/features/server';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const ReactionBody = z.looseObject({
  groupId: z.string().optional(),
  messageId: z.string().optional(),
  type: z.string().optional(),
});

/**
 * /api/group-chat/reactions — a member reacts to a message in their group's chat (task 304).
 *
 * POST {groupId, messageId, type} adds the caller's reaction; DELETE ?groupId=&messageId=&type= takes it
 * back. Identity is the JWT only (the reaction is always the caller's own). The server Stream client
 * bypasses Stream's permissions, so this route is the gate: chat_reactions on for the caller, a member
 * of the group (mayEnter), the message in THIS group's channel and not deleted, and a known type.
 * No push: a reaction is quiet. Stored as Stream reactions, so no migration.
 */
type Gate =
  | { error: NextResponse }
  | { error?: undefined; channel: ReturnType<ReturnType<typeof getStreamServerClient>['channel']>; athleteId: string; type: ReactionType };

async function gate(caller: VerifiedCaller, groupId: string, messageId: string, type: unknown): Promise<Gate> {
  if (!caller.athleteId) return { error: NextResponse.json({ error: 'no athlete identity', code: 'no_athlete' }, { status: 403 }) };
  // Gated rollout: chat_reactions is off by default and the server enforces it, not just the page.
  if (!(await isFeatureEnabled('chat_reactions', caller.athleteId).catch(() => false))) {
    return { error: NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 }) };
  }
  if (!groupId || !messageId) return { error: NextResponse.json({ error: 'groupId and messageId required', code: 'bad_request' }, { status: 400 }) };
  if (!isReactionType(type)) return { error: NextResponse.json({ error: 'unknown reaction', code: 'unknown_reaction' }, { status: 400 }) };
  const db = createServerClient();
  // Q-097: roster, closed-world scope and left, failing closed — same gate as every chat read.
  const access = await chatAccess(db, caller, groupId);
  if (access.denied) return { error: NextResponse.json(denialBody(access.denied), { status: access.denied.status }) };
  const stream = getStreamServerClient();
  let message: { cid?: string; type?: string; deleted_at?: unknown } | null = null;
  try {
    message = (await stream.getMessage(messageId))?.message ?? null;
  } catch {
    message = null;
  }
  // An id from another chat (a private academy thread) is a 404 here, same as a missing one.
  if (!message || message.cid !== `${CHANNEL_TYPE}:${groupChannelId(groupId)}`) {
    return { error: NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 }) };
  }
  if (message.type === 'deleted' || message.deleted_at) return { error: NextResponse.json({ error: 'message deleted', code: 'message_deleted' }, { status: 409 }) };
  return { channel: stream.channel(CHANNEL_TYPE, groupChannelId(groupId)), athleteId: caller.athleteId, type };
}

export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const parsed = await parseJsonBody(request, ReactionBody);
    if (!parsed.ok) return parsed.response;
    const body = parsed.data;
    const groupId = String(body?.groupId || '').trim();
    const messageId = String(body?.messageId || '').trim();
    const g = await gate(caller, groupId, messageId, body?.type);
    if (g.error) return g.error;
    // enforce_unique: false — a member may leave 👍 and 🔥 on the same message; the same type twice is one.
    await g.channel.sendReaction(messageId, { type: g.type, user_id: g.athleteId } as never);
    return NextResponse.json({ ok: true, type: g.type });
  } catch (err: unknown) {
    console.error('POST /api/group-chat/reactions error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const { searchParams } = new URL(request.url);
    const groupId = (searchParams.get('groupId') || '').trim();
    const messageId = (searchParams.get('messageId') || '').trim();
    const g = await gate(caller, groupId, messageId, searchParams.get('type'));
    if (g.error) return g.error;
    try {
      await g.channel.deleteReaction(messageId, g.type, g.athleteId);
    } catch (err) {
      // Taking back a reaction that isn't there (a double tap) is already the state the member wants.
      if (/not found|doesn't exist|does not exist/i.test(String(err))) return NextResponse.json({ ok: true, type: g.type, absent: true });
      throw err;
    }
    return NextResponse.json({ ok: true, type: g.type });
  } catch (err: unknown) {
    console.error('DELETE /api/group-chat/reactions error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
