import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { groupChatMembers } from '@/lib/group-chat/server';
import { mayEnter } from '@/lib/group-chat/logic';
import {
  muteUntil, parseMuteDuration, settingsUnmigrated, settingsUnmigratedResponse, writeChatSetting,
} from '@/lib/group-chat/settings';
import { setMuted } from '@/lib/group-chat/mutes';
import { internalErrorBody } from '@/lib/api-error';
import { isFeatureEnabled } from '@/lib/features/server';

export const dynamic = 'force-dynamic';

/**
 * /api/group-chat/mute — the caller mutes or unmutes ONE group's chat for themselves (task 220).
 * Muted = still in the room, no push for its messages (the push loop in
 * /api/group-chat/messages skips them). Identity is the JWT's; the body names only the group.
 * 503 while migration 382 is unapplied. Timed mute (POST/DELETE, task 220) sits beside the b27
 * on/off mute (PUT, #305, table group_chat_mutes from 370): the push skips a member muted by either,
 * and either unmute clears both.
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
    // Also clear the b27 on/off mute (PUT below, migration 370), so "unmute" is one answer.
    await setMuted(g.db, g.athleteId, groupId, false);
    return NextResponse.json({ ok: true, groupId, muted: false });
  } catch (err: unknown) {
    console.error('DELETE /api/group-chat/mute error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}

/**
 * PUT /api/group-chat/mute {groupId, muted} — the caller mutes or unmutes one group chat for THEMSELF.
 * Identity is the JWT only; the body names a group, never a person. 503 while migration 370 is unapplied.
 */
export async function PUT(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.athleteId) return NextResponse.json({ error: 'no athlete' }, { status: 403 });
    // Gated rollout: native_chat_mute is off by default and the server enforces it, not just the app.
    if (!(await isFeatureEnabled('native_chat_mute', caller.athleteId).catch(() => false))) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    const body = await request.json().catch(() => ({}));
    const groupId = typeof body?.groupId === 'string' ? body.groupId : '';
    if (!groupId || typeof body?.muted !== 'boolean') {
      return NextResponse.json({ error: 'groupId and muted required' }, { status: 400 });
    }
    const db = createServerClient();
    const members = await groupChatMembers(db, groupId);
    if (!members) return NextResponse.json({ error: 'not found' }, { status: 404 });
    if (!mayEnter(caller, members)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    const r = await setMuted(db, caller.athleteId, groupId, body.muted);
    // Unmute clears a timed mute too (POST above, migration 382); best-effort while 382 is unapplied.
    if (!body.muted && r === 'ok') await writeChatSetting(db, groupId, caller.athleteId, { mutedUntil: null }).catch(() => null);
    if (r === 'unavailable') return NextResponse.json({ error: 'mute not available yet' }, { status: 503 });
    if (r === 'failed') return NextResponse.json(internalErrorBody(), { status: 500 });
    return NextResponse.json({ ok: true, muted: body.muted });
  } catch (err: unknown) {
    console.error('PUT /api/group-chat/mute error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
