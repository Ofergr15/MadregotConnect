/**
 * POST /api/run-chat/token
 *
 * Mints a Stream Chat token for the authenticated user.
 * Identity comes from the verified JWT — callers cannot request tokens for other users.
 * Also returns the apiKey so the client doesn't need NEXT_PUBLIC_STREAM_API_KEY.
 */
import { NextResponse } from 'next/server';
import { requireSession, authError } from '@/lib/auth-session';
import { isClosedRow } from '@/lib/auth/closed-row';
import { createServerClient } from '@/lib/supabase/server';
import {
  getStreamServerClient,
  ensureAiUser,
  aiCoachAvatarUrl,
  humanCoachAvatarUrl,
} from '@/lib/stream/server';
import { tokenIssuedAt } from '@/lib/account/chat-erase';
import { selfDeleteErasesChats } from '@/lib/account/chat-switch';
import { readChatRecord } from '@/lib/stream/chat-record';
import { putBackInChats } from '@/lib/stream/chat-return';
import { chatClosesOn } from '@/lib/stream/closes-switch';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/** Somebody who came back waits this long at most for their chats; the rest comes with the next token. */
const PUT_BACK_MS = 6000;

function roleToHebrew(role: string): string {
  switch (role) {
    case 'admin':
      return 'מנהל';
    case 'coach':
    case 'academy_coach':
      return 'מאמן';
    case 'core_runner':
      return 'רץ ליבה';
    case 'runner':
      return 'רץ';
    case 'viewer':
      return 'צופה';
    default:
      return role || '';
  }
}

export async function POST(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return authError(auth);
  const { user } = auth;

  try {
    const stream = getStreamServerClient();
    await ensureAiUser(stream);

    const roleLabel = roleToHebrew(user.role);
    const baseName = user.name || user.email;
    const displayName = roleLabel ? `${baseName} · ${roleLabel}` : baseName;
    const userId = user.athleteId ?? user.email;

    const supabase = createServerClient();
    // Their chats were closed once (lib/stream/chat-record): that is asked whatever the switch says now.
    const [closes, record] = await Promise.all([chatClosesOn(supabase), user.athleteId ? readChatRecord(supabase, user.athleteId) : null]);

    let image: string | undefined;
    if (user.athleteId) {
      const { data: athlete } = await supabase
        .from('athletes')
        .select('avatar_url, status')
        .eq('id', user.athleteId)
        .maybeSingle();
      // The session may be up to a minute old: somebody removed since gets no new token (lib/stream/end-chat).
      if ((closes || record) && isClosedRow({ status: athlete?.status, email: user.athleteEmail }, user.email)) {
        return authError({ status: 403, error: 'account-inactive' });
      }
      image = athlete?.avatar_url || undefined;
    }
    if (user.isStaff) image = humanCoachAvatarUrl();

    await stream.upsertUser({
      id: userId,
      name: displayName,
      role: 'user',
      ...(image ? { image } : {}),
    });

    // With a time on it, so that deleting the account can take it back, and a removal too (lib/stream/end-chat). It is also what makes
    // a restored person's new token valid again: after a removal Stream refuses one without a time. Without either lock, and never closed: as it was.
    // Back within a minute of the removal: the time is that of the removal, or Stream would still refuse it.
    const closedAt = record && record !== 'failed' ? Math.ceil(Date.parse(record.at) / 1000) || 0 : 0;
    const dated = selfDeleteErasesChats() || closes || !!record;
    const token = dated ? stream.createToken(userId, undefined, Math.max(tokenIssuedAt(), closedAt)) : stream.createToken(userId);
    if (user.athleteId && !user.viewingAsBy && record && record !== 'failed') await putBackInChats(stream, supabase, user.athleteId, record, Date.now() + PUT_BACK_MS);

    return NextResponse.json({
      apiKey: process.env.STREAM_API_KEY!,
      userId,
      token,
      userName: baseName,
      roleLabel,
      isStaff: user.isStaff,
      imageUrl: image ?? null,
      aiAvatarUrl: aiCoachAvatarUrl(),
    });
  } catch (err: unknown) {
    console.error('POST /api/run-chat/token error:', errorCode(err));
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
