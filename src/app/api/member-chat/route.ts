import { answer, blocksOf, failed, later, markDelivered, memberChatGate, packNames, peopleFor, personOut } from '@/lib/member-chat/server';

export const dynamic = 'force-dynamic';

interface Row { other_id: string; last_body: string; last_sender: string; last_at: string; unread: number }

// GET /api/member-chat → { chats: [{ athleteId, name, avatarUrl, pack, lastText, lastMine, lastAt, unread }] }, newest first.
// The caller's own private conversations. Left out: whoever they blocked, and whoever may not have such a conversation (now).
// Fetching it is what makes their new messages "delivered" for whoever wrote them.
export async function GET(request: Request) {
  try {
    const me = await memberChatGate(request);
    if (me.denied) return me.denied;
    const { data, error } = await me.db.rpc('member_chat_inbox', { p_me: me.id });
    if (error) throw error;
    const rows = (data ?? []) as Row[];
    const [people, blocks, packs] = await Promise.all([peopleFor(me, rows.map((r) => r.other_id)), blocksOf(me.db, me.id), packNames(me.db)]);
    const shown = rows.filter((r) => people.has(r.other_id) && !blocks.mine.has(r.other_id));
    const fresh = shown.filter((r) => Number(r.unread) > 0).map((r) => r.other_id);
    if (fresh.length) await later(() => markDelivered(me, fresh));
    return answer({ chats: shown.map((r) => {
      const p = people.get(r.other_id)!;
      return { ...personOut(p, packs), lastText: r.last_body, lastMine: r.last_sender === me.id, lastAt: new Date(r.last_at).toISOString(), unread: Number(r.unread) };
    }) });
  } catch (err) { return failed('GET list', err); }
}
