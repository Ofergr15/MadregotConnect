import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { groupChatMembers } from '@/lib/group-chat/server';
import { mayEnter } from '@/lib/group-chat/logic';
import { setMuted } from '@/lib/group-chat/mutes';
import { internalErrorBody } from '@/lib/api-error';
import { isFeatureEnabled } from '@/lib/features/server';

export const dynamic = 'force-dynamic';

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
