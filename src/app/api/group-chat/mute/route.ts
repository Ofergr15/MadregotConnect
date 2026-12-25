import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { groupChatMembers } from '@/lib/group-chat/server';
import { mayEnter, rosterUnsure } from '@/lib/group-chat/logic';
import {
  muteUntil, parseMuteDuration, setMuted, unmigrated, unmigratedResponse, writeChatSetting,
} from '@/lib/group-chat/mutes';
import { internalErrorBody } from '@/lib/api-error';
import { isFeatureEnabled } from '@/lib/features/server';

export const dynamic = 'force-dynamic';

/**
 * /api/group-chat/mute — the caller mutes or unmutes ONE group's chat for themselves (task 220).
 * Muted = still in the room, no push for its messages (the push loop in
 * /api/group-chat/messages skips them). Identity is the JWT's; the body names only the group.
 * One table, `group_chat_mutes` (370, #305), one row per member: the b27 on/off mute (PUT) is an
 * endless mute on it, the timed mute (POST, task 220) sets `muted_until` (migration 385), and any
 * unmute (PUT muted:false or DELETE) clears both. POST answers 503 while 385 is unapplied.
 */

async function gate(caller: VerifiedCaller, groupId: string) {
  if (!groupId) return { error: NextResponse.json({ error: 'groupId required', code: 'bad_request' }, { status: 400 }) };
  if (!caller.athleteId) return { error: NextResponse.json({ error: 'no athlete identity', code: 'forbidden' }, { status: 403 }) };
  const db = createServerClient();
  const roster = await groupChatMembers(db, groupId);
  if (!roster) return { error: NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 }) };
  if (rosterUnsure(roster, caller.athleteId)) throw new Error(`chat roster not read: ${groupId}`); // not known is not a no
  if (!mayEnter(caller, roster.ids)) return { error: NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 }) };
  return { db, athleteId: caller.athleteId };
}

/** POST {groupId, duration: '8h' | '1w' | 'always'} → {ok, groupId, muted: true, mutedUntil} (null = always). */
export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const body = await request.json().catch(() => ({}));
    const groupId = String(body?.groupId || '').trim();
    const duration = parseMuteDuration(body?.duration);
    if (!duration) return NextResponse.json({ error: "duration must be '8h', '1w' or 'always'", code: 'bad_request' }, { status: 400 });
    const g = await gate(caller, groupId);
    if (g.error) return g.error;
    const mutedUntil = muteUntil(duration, new Date());
    const { error } = await writeChatSetting(g.db, groupId, g.athleteId, { muted: true, mutedUntil });
    if (error) {
      if (unmigrated(error)) return unmigratedResponse();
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
    // Same write as PUT muted:false: clears a timed and an endless mute alike, keeps a leave; works on 370 alone.
    const r = await setMuted(g.db, g.athleteId, groupId, false);
    if (r === 'unavailable') return unmigratedResponse();
    if (r === 'failed') return NextResponse.json(internalErrorBody(), { status: 500 });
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
    if (!caller.athleteId) return NextResponse.json({ error: 'no athlete', code: 'forbidden' }, { status: 403 });
    // Gated rollout: native_chat_mute is off by default and the server enforces it, not just the app.
    if (!(await isFeatureEnabled('native_chat_mute', caller.athleteId).catch(() => false))) {
      return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
    }
    const body = await request.json().catch(() => ({}));
    const groupId = typeof body?.groupId === 'string' ? body.groupId : '';
    if (!groupId || typeof body?.muted !== 'boolean') {
      return NextResponse.json({ error: 'groupId and muted required', code: 'bad_request' }, { status: 400 });
    }
    const db = createServerClient();
    const roster = await groupChatMembers(db, groupId);
    if (!roster) return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
    if (rosterUnsure(roster, caller.athleteId)) throw new Error(`chat roster not read: ${groupId}`);
    if (!mayEnter(caller, roster.ids)) return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
    const r = await setMuted(db, caller.athleteId, groupId, body.muted);
    if (r === 'unavailable') return NextResponse.json({ error: 'mute not available yet', code: 'unavailable' }, { status: 503 });
    if (r === 'failed') return NextResponse.json(internalErrorBody(), { status: 500 });
    return NextResponse.json({ ok: true, muted: body.muted });
  } catch (err: unknown) {
    console.error('PUT /api/group-chat/mute error:', err);
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
