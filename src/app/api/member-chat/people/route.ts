import { answer, blocksOf, failed, memberChatGate, packNames, peopleFor, personOut } from '@/lib/member-chat/server';
import { unlistedFor } from '@/lib/search/unlisted';

export const dynamic = 'force-dynamic';

// GET /api/member-chat/people → { people: [{ athleteId, name, avatarUrl, pack }] }, by name: whom the caller may write to.
// Not here: whoever they blocked, whoever asked not to be found, anybody not surely 21, and whoever has no such screen yet.
export async function GET(request: Request) {
  try {
    const me = await memberChatGate(request);
    if (me.denied) return me.denied;
    const [people, blocks, packs, unlisted] = await Promise.all([peopleFor(me), blocksOf(me.db, me.id), packNames(me.db), unlistedFor(me.db, me.caller)]);
    const out = [...people.values()].filter((p) => !blocks.mine.has(p.id) && !unlisted.has(p.id)).map((p) => personOut(p, packs));
    return answer({ people: out.sort((a, b) => a.name.localeCompare(b.name, 'he')) });
  } catch (err) { return failed('GET people', err); }
}
