import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requirePackLeader } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { forLeader } from '@/lib/packs/leader-safe';
import { toMoment } from '@/lib/packs/moments';
import { packChannelId } from '@/lib/packs/server';
import { syncGroupChats } from '@/lib/group-chat/server';
import { chatYouthIds } from '@/lib/youth/chat';
import { CHANNEL_TYPE, getStreamServerClient } from '@/lib/stream/server';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const NOT_POSTED = { status: 502, error: 'ההודעה לא נשלחה לדבוקה. אפשר לנסות שוב.', code: 'not_posted' };
const NO_SENDER = { status: 422, error: 'אי אפשר לשלוח מהחשבון הזה: אין לו פרופיל של רץ.', code: 'no_sender' };
const CHAT_OFF = { status: 422, error: 'הצ׳אט של הדבוקה סגור כרגע, ולכן ההודעה לא נשלחה.', code: 'chat_off' };
const EMPTY = { status: 422, error: 'ההודעה ריקה, ולכן לא נשלחה.', code: 'empty' };

/** The two switches that open the pack chat in the app, for whoever sends. Both off = nobody could read the message. Under 21: never (a failed read throws). */
async function chatOn(athleteId: string, db: ReturnType<typeof createServerClient>): Promise<boolean> {
  if ((await chatYouthIds(db)).has(athleteId)) return false;
  return (await Promise.all((['native_pack_chat', 'academy_pack_chat'] as const).map((f) => isFeatureEnabled(f, athleteId, db)))).some(Boolean);
}

/** True when the message is in the pack chat, from this try or from an earlier one whose answer was lost. */
async function postMoment(packId: string, momentId: string, text: string, userId: string): Promise<boolean> {
  const messageId = `moment-${momentId}`;
  try {
    const stream = getStreamServerClient();
    try {
      await stream.channel(CHANNEL_TYPE, packChannelId(packId)).sendMessage({ id: messageId, text, user_id: userId } as never);
      return true;
    } catch (err) {
      console.warn('pack moment: Stream post failed', errorCode(err));
      return !!(await stream.getMessage(messageId))?.message;
    }
  } catch {
    return false;
  }
}

/**
 * POST /api/packs/:id/moments/:mid/send — a person presses send; nothing sends on its own.
 * Claims `sent_at` atomically (WHERE sent_at IS NULL) so a double tap sends once, then posts
 * the body into the pack chat. Not posted = not sent: the claim is given back, so the moment
 * can be sent again, and the answer is an error (`posted: false`), because the installed app
 * reads any 200 as "sent". The chat message carries the moment's own id, so a post whose answer
 * was lost is found, and sending again can never put it in the chat twice. Never a 409 here:
 * the app reads that as "already sent". While the pack chat is off nothing is claimed or sent: 422 `chat_off`.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string; mid: string }> }) {
  try {
    const { id, mid } = await params;
    const { denied, caller } = await requirePackLeader(request, id);
    if (denied) return denied;
    if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as' }, { status: 403 });
    const db = createServerClient();
    if (caller.athleteId && !(await chatOn(caller.athleteId, db))) {
      const { data: m, error: readError } = await db.from('pack_moments').select('id, kind, body, send_at, sent_at, ready_by')
        .eq('id', mid).eq('pack_id', id).maybeSingle();
      if (readError) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
      if (!m) return NextResponse.json({ error: 'not found' }, { status: 404 });
      if (m.sent_at) return NextResponse.json(forLeader({ moment: toMoment(m), alreadySent: true }));
      const { status, ...body } = CHAT_OFF;
      return NextResponse.json({ ...body, posted: false }, { status });
    }
    const claimedAt = new Date().toISOString();
    const { data: claimed, error } = await db.from('pack_moments')
      .update({ sent_at: claimedAt, sent_by: caller.athleteId })
      .eq('id', mid).eq('pack_id', id).is('sent_at', null)
      .select('id, kind, body, send_at, sent_at, ready_by').maybeSingle();
    if (error) return NextResponse.json({ error: 'Internal error' }, { status: 500 });
    if (!claimed) {
      const { data: existing } = await db.from('pack_moments').select('id, kind, body, send_at, sent_at, ready_by')
        .eq('id', mid).eq('pack_id', id).maybeSingle();
      if (!existing) return NextResponse.json({ error: 'not found' }, { status: 404 });
      return NextResponse.json(forLeader({ moment: toMoment(existing), alreadySent: true }));
    }
    const refusal = !caller.athleteId ? NO_SENDER : !claimed.body.trim() ? EMPTY
      // The room first: not known who is in it, nothing is posted into it, and the moment can be sent again.
      : !(await syncGroupChats(db, [id], { createdBy: caller.athleteId })) ? NOT_POSTED
      : await postMoment(id, mid, claimed.body, caller.athleteId) ? null : NOT_POSTED;
    if (!refusal) return NextResponse.json(forLeader({ moment: toMoment(claimed), posted: true }));
    // Only our own claim, and once more if the first try failed: a claim left behind hides a moment nobody got.
    for (let i = 0; i < 2; i += 1) {
      const { error: undo } = await db.from('pack_moments').update({ sent_at: null, sent_by: null })
        .eq('id', mid).eq('pack_id', id).eq('sent_at', claimedAt);
      if (!undo) break;
      console.error('pack moment: not posted, and still marked sent', mid, errorCode(undo));
    }
    const { status, ...body } = refusal;
    return NextResponse.json({ ...body, posted: false }, { status });
  } catch (err: any) {
    console.error('POST /api/packs/[id]/moments/[mid]/send error:', errorCode(err));
    return NextResponse.json(internalErrorBody('failed'), { status: 500 });
  }
}
