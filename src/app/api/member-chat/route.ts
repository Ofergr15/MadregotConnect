import { answer, blocksOf, failed, memberChatGate, packNames, peopleFor, personOut } from '@/lib/member-chat/server';

export const dynamic = 'force-dynamic';

interface Row { other_id: string; last_body: string; last_sender: string; last_at: string; unread: number }

// GET /api/member-chat → { chats: [{ athleteId, name, avatarUrl, pack, lastText, lastMine, lastAt, unread }] }, newest first.
// The caller's own private conversations. Left out: whoever they blocked, and whoever may not have such a conversation (now).
export async function GET(request: Request) {
  try {
    const me = await memberChatGate(request);
    if (me.denied) return me.denied;
    const { data, error } = await me.db.rpc('member_chat_inbox', { p_me: me.id });
    if (error) throw error;
    const rows = (data ?? []) as Row[];
    const [people, blocks, packs] = await Promise.all([peopleFor(me, rows.map((r) => r.other_id)), blocksOf(me.db, me.id), packNames(me.db)]);
    return answer({ chats: rows.flatMap((r) => {
      const p = people.get(r.other_id);
      if (!p || blocks.mine.has(r.other_id)) return [];
      return [{ ...personOut(p, packs), lastText: r.last_body, lastMine: r.last_sender === me.id, lastAt: new Date(r.last_at).toISOString(), unread: Number(r.unread) }];
    }) });
  } catch (err) { return failed('GET list', err); }
}
