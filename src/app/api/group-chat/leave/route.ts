import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { getStreamServerClient, CHANNEL_TYPE } from '@/lib/stream/server';
import { groupChannelId, groupChatMembers } from '@/lib/group-chat/server';
import { mayEnter, rosterUnsure } from '@/lib/group-chat/logic';
import { hasPackChat } from '@/lib/group-chat/switch';
import { unmigrated, unmigratedResponse, writeChatSetting } from '@/lib/group-chat/mutes';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * /api/group-chat/leave — the caller leaves, or comes back to, ONE group's chat (task 220).
 * Leaving takes them off the chat list, out of the Stream channel and off its pushes; their
 * group membership (pack, plan, everything else) is untouched, which is why they may rejoin
 * any time without asking anyone. Identity is the JWT's. 503 while migration 385 is unapplied.
 */

async function gate(caller: VerifiedCaller, groupId: string) {
  if (!groupId) return { error: NextResponse.json({ error: 'groupId required', code: 'bad_request' }, { status: 400 }) };
  if (!caller.athleteId) return { error: NextResponse.json({ error: 'no athlete identity', code: 'forbidden' }, { status: 403 }) };
  const db = createServerClient();
  if (!(await hasPackChat(db, caller.athleteId))) return { error: NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 }) };
  const roster = await groupChatMembers(db, groupId);
  if (!roster) return { error: NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 }) };
  if (rosterUnsure(roster, caller.athleteId)) throw new Error(`chat roster not read: ${groupId}`); // not known is not a no
  if (!mayEnter(caller, roster.ids)) return { error: NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 }) };
  return { db, athleteId: caller.athleteId };
}

/** Stream membership follows, best-effort: the DB row is the truth and every later open re-syncs. */
async function streamMembership(groupId: string, athleteId: string, action: 'remove' | 'add') {
  try {
    const channel = getStreamServerClient().channel(CHANNEL_TYPE, groupChannelId(groupId));
    if (action === 'remove') await channel.removeMembers([athleteId]);
    else await channel.addMembers([athleteId]);
  } catch (err) {
    console.warn(`group chat leave: Stream ${action}Members failed`, errorCode(err));
  }
}

/** POST {groupId} → {ok, groupId, left: true, leftAt}. Leaving again just moves the time. */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const body = await request.json().catch(() => ({}));
    const groupId = String(body?.groupId || '').trim();
    const g = await gate(caller, groupId);
    if (g.error) return g.error;
    const leftAt = new Date().toISOString();
    const { error } = await writeChatSetting(g.db, groupId, g.athleteId, { leftAt });
    if (error) {
      if (unmigrated(error)) return unmigratedResponse();
      throw error;
    }
    await streamMembership(groupId, g.athleteId, 'remove');
    return NextResponse.json({ ok: true, groupId, left: true, leftAt });
  } catch (err: unknown) {
    console.error('POST /api/group-chat/leave error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/** DELETE ?groupId= → {ok, groupId, left: false}: back in the room. A mute set before leaving stays. */
export async function DELETE(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const groupId = (new URL(request.url).searchParams.get('groupId') || '').trim();
    const g = await gate(caller, groupId);
    if (g.error) return g.error;
    const { error } = await writeChatSetting(g.db, groupId, g.athleteId, { leftAt: null });
    if (error) {
      if (unmigrated(error)) return unmigratedResponse();
      throw error;
    }
    await streamMembership(groupId, g.athleteId, 'add');
    return NextResponse.json({ ok: true, groupId, left: false });
  } catch (err: unknown) {
    console.error('DELETE /api/group-chat/leave error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
