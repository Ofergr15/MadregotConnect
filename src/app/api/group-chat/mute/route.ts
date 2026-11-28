import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { groupChatMembers } from '@/lib/group-chat/server';
import { mayEnter } from '@/lib/group-chat/logic';
import {
  muteUntil, parseMuteDuration, settingsUnmigrated, settingsUnmigratedResponse, writeChatSetting,
} from '@/lib/group-chat/settings';
import { internalErrorBody } from '@/lib/api-error';

export const dynamic = 'force-dynamic';

/**
 * /api/group-chat/mute — the caller mutes or unmutes ONE group's chat for themselves (task 220).
 * Muted = still in the room, no push for its messages (the push loop in
 * /api/group-chat/messages skips them). Identity is the JWT's; the body names only the group.
 * 503 while migration 370 is unapplied.
 */

async function gate(caller: VerifiedCaller, groupId: string) {
  if (!groupId) return { error: NextResponse.json({ error: 'groupId required' }, { status: 400 }) };
  if (!caller.athleteId) return { error: NextResponse.json({ error: 'no athlete identity' }, { status: 403 }) };
  const db = createServerClient();
  const members = await groupChatMembers(db, groupId);
  if (!members) return { error: NextResponse.json({ error: 'not found' }, { status: 404 }) };
  if (!mayEnter(caller, members)) return { error: NextResponse.json({ error: 'forbidden' }, { status: 403 }) };
  return { db, athleteId: caller.athleteId };
}

/** POST {groupId, duration: '8h' | '1w' | 'always'} → {ok, groupId, muted: true, mutedUntil}. */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const body = await request.json().catch(() => ({}));
    const groupId = String(body?.groupId || '').trim();
    const duration = parseMuteDuration(body?.duration);
    if (!duration) return NextResponse.json({ error: "duration must be '8h', '1w' or 'always'" }, { status: 400 });
    const g = await gate(caller, groupId);
    if (g.error) return g.error;
    const mutedUntil = muteUntil(duration, new Date());
    const { error } = await writeChatSetting(g.db, groupId, g.athleteId, { mutedUntil });
    if (error) {
      if (settingsUnmigrated(error)) return settingsUnmigratedResponse();
      throw error;
    }
    return NextResponse.json({ ok: true, groupId, muted: true, mutedUntil });
  } catch (err: unknown) {
    console.error('POST /api/group-chat/mute error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/** DELETE ?groupId= → {ok, groupId, muted: false}. Unmuting a chat that isn't muted is fine. */
export async function DELETE(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const groupId = (new URL(request.url).searchParams.get('groupId') || '').trim();
    const g = await gate(caller, groupId);
    if (g.error) return g.error;
    const { error } = await writeChatSetting(g.db, groupId, g.athleteId, { mutedUntil: null });
    if (error) {
      if (settingsUnmigrated(error)) return settingsUnmigratedResponse();
      throw error;
    }
    return NextResponse.json({ ok: true, groupId, muted: false });
  } catch (err: unknown) {
    console.error('DELETE /api/group-chat/mute error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
