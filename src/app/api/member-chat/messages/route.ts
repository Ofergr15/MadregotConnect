import { after } from 'next/server';
import { clientIdOf, insertOnce } from '@/lib/api/client-id';
import { answer, blocksOf, conversation, failed, memberChatGate, packNames, peopleFor, personOut, refuse } from '@/lib/member-chat/server';
import { MEMBER_CHAT_TABLE, MEMBER_PAGE, MEMBER_TEXT_MAX, pairKey, PER_HOUR, retryAfter, toMessage, UUID, type MessageRow } from '@/lib/member-chat/rules';
import { academyThreadMessageCopy } from '@/lib/notifications/copy';
import { notifyAthlete } from '@/lib/push';
import { isStaffRow } from '@/lib/youth/world';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET  /api/member-chat/messages?athleteId=<uuid>[&before=<at>] → { athleteId, name, avatarUrl, pack, blocked, messages, hasMore }
// POST /api/member-chat/messages { athleteId, text, id? }       → 201 { message }   (id: a uuid of the client; sent again = saved once)
//
// One conversation of the caller with one other member. `blocked` = the caller blocked them: nothing can be sent until they undo it (409).
// When it is the other one who blocked, the message is kept as held: they never get it, and the answer says nothing about it.
const COLS = 'id, sender_id, recipient_id, body, created_at';
const idOf = (v: unknown) => (typeof v === 'string' && UUID.test(v.trim()) ? v.trim().toLowerCase() : null);

export async function GET(request: Request) {
  try {
    const me = await memberChatGate(request);
    if (me.denied) return me.denied;
    const params = new URL(request.url).searchParams;
    const other = idOf(params.get('athleteId'));
    const before = params.get('before');
    if (!other || (before && !Number.isFinite(Date.parse(before)))) return refuse(400, 'bad_request');
    const person = (await peopleFor(me, [other])).get(other);
    if (!person) return refuse(404, 'not_found');
    let q = conversation(me, other, COLS);
    if (before) q = q.lt('created_at', new Date(before).toISOString());
    const [{ data, error }, blocks, packs] = await Promise.all([
      q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(MEMBER_PAGE + 1), blocksOf(me.db, me.id), packNames(me.db),
    ]);
    if (error) throw error;
    const rows = (data ?? []) as unknown as MessageRow[];
    return answer({
      ...personOut(person, packs), blocked: blocks.mine.has(other),
      messages: rows.slice(0, MEMBER_PAGE).reverse().map((r) => toMessage(r, me.id)), hasMore: rows.length > MEMBER_PAGE,
    });
  } catch (err) { return failed('GET messages', err); }
}

export async function POST(request: Request) {
  try {
    const me = await memberChatGate(request);
    if (me.denied) return me.denied;
    const { db } = me;
    const body = (await request.json().catch(() => null)) as { athleteId?: unknown; text?: unknown; id?: unknown } | null;
    const other = idOf(body?.athleteId);
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!other || other === me.id) return refuse(400, 'bad_request');
    if (!text) return refuse(400, 'empty');
    if (text.length > MEMBER_TEXT_MAX) return refuse(400, 'too_long');

    const now = Date.now();
    const [people, blocks, recent] = await Promise.all([
      peopleFor(me, [other]), blocksOf(db, me.id),
      db.from(MEMBER_CHAT_TABLE).select('created_at').eq('sender_id', me.id).gte('created_at', new Date(now - 3_600_000).toISOString())
        .order('created_at', { ascending: false }).limit(PER_HOUR),
    ]);
    const person = people.get(other);
    if (!person) return refuse(404, 'not_found');
    if (blocks.mine.has(other)) return refuse(409, 'blocked');
    if (recent.error) throw recent.error;
    const wait = retryAfter((recent.data as { created_at: string }[]).map((r) => r.created_at), now);
    if (wait !== null) return refuse(429, 'rate_limited', { retryAfterSec: wait });

    const held = blocks.ofMe.has(other);
    const row = { pair_key: pairKey(me.id, other), sender_id: me.id, recipient_id: other, body: text, held };
    const { data, error, repeat } = await insertOnce<MessageRow>(
      clientIdOf(body?.id),
      (id) => db.from(MEMBER_CHAT_TABLE).insert({ ...id, ...row }).select(COLS).single(),
      (id) => db.from(MEMBER_CHAT_TABLE).select(COLS).eq('id', id).eq('sender_id', me.id).maybeSingle(),
      (r) => r.body === text && r.recipient_id === other,
    );
    if (error || !data) throw error ?? new Error('not saved');

    if (!held && !repeat) {
      const tell = async () => {
        try {
          await notifyAthlete({
            athleteId: other, kind: 'member_message', actorAthleteId: me.id,
            copy: (locale) => academyThreadMessageCopy(locale, { name: me.row.name, text }),
            url: `/dashboard?memberChat=${me.id}`, tag: `member-chat-${me.id}`, objectId: me.id,
            // The staff's own `teammates` is off until they turn it on; words written to them alone still arrive, through `coach`.
            category: 'teammates', ...(isStaffRow(person as never) ? { orCategory: 'coach' as const } : {}),
          });
        } catch (err) { console.error('[member-chat] push:', errorCode(err)); }
      };
      try { after(tell); } catch { await tell(); } // outside a request there is no "after"
    }
    return answer({ message: toMessage(data, me.id) }, 201);
  } catch (err) { return failed('POST message', err); }
}
