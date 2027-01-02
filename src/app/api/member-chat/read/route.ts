import { answer, failed, memberChatGate, refuse } from '@/lib/member-chat/server';
import { MEMBER_CHAT_TABLE, pairKey, UUID } from '@/lib/member-chat/rules';

export const dynamic = 'force-dynamic';

// POST /api/member-chat/read { athleteId, upTo } → { ok: true }: the caller has read this conversation up to a message's `at`.
// The caller's own unread count uses it, and the other person's ticks (GET messages, `receipt`), unless one of the two turned
// read receipts off.
export async function POST(request: Request) {
  try {
    const me = await memberChatGate(request);
    if (me.denied) return me.denied;
    const body = (await request.json().catch(() => null)) as { athleteId?: unknown; upTo?: unknown } | null;
    const other = typeof body?.athleteId === 'string' && UUID.test(body.athleteId) ? body.athleteId.toLowerCase() : null;
    const upTo = typeof body?.upTo === 'string' ? Date.parse(body.upTo) : NaN;
    if (!other || !Number.isFinite(upTo)) return refuse(400, 'bad_request');
    // `at` is in whole milliseconds, the row is finer.
    const { error } = await me.db.from(MEMBER_CHAT_TABLE).update({ read_at: new Date().toISOString() })
      .eq('pair_key', pairKey(me.id, other)).eq('recipient_id', me.id).eq('held', false).is('read_at', null)
      .lt('created_at', new Date(upTo + 1).toISOString());
    if (error) throw error;
    return answer({ ok: true });
  } catch (err) { return failed('POST read', err); }
}
