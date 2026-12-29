import type { SupabaseClient } from '@supabase/supabase-js';
import { errorCode } from '@/lib/errors/swallowed';
import { resolveClubScope, type FeatureKey } from '@/lib/features/flags';
import { readClubEnablementRows, readEnablementRows } from '@/lib/features/server';
import { packMembers } from '@/lib/packs/server';
import { CHANNEL_TYPE, getStreamServerClient } from '@/lib/stream/server';
import { sharedYouthRead } from '@/lib/youth/chat';
import { chatExclusions } from './mutes';
import { currentMemberIds, groupChannelId, groupChatMembers, membersLeaving, syncGroupChats, whoIsInTheClub } from './server';
import { havePackChat, PACK_CHAT_SWITCH, withPackChat } from './switch';

/** The step's own switch, for the whole club: only the club row counts. */
export const HOURLY_SWITCH: FeatureKey = 'pack_chat_hourly_right';
/** Never longer than this inside the tick; what was not reached waits an hour. */
const BUDGET_MS = 15_000;
const PAGE = 30;

/**
 * Once an hour: the rooms that are in use hold the people of the pack as they are now. An open of a chat and a pack move do
 * it for their own room at once; this is for what neither sees: a new or former leader or coach, somebody let into the club
 * or out of it, in a room nobody opened since. The same rules and the same call as those two (syncGroupChats).
 *
 * Behind `pack_chat_hourly_right`: off, or not read (said in the log) = one read of that switch and nothing else.
 *
 * Only a pack where a member of it has `native_pack_chat`: nobody has it = no pack is read, and Stream
 * is not asked. A room nobody opened yet is not made. Not read = that room is left as it is. Nobody is told and nothing is
 * written into a chat. Returns how many rooms were put right; throws when the packs or the chat's own switch were not read.
 */
export async function keepPackChatsRight(db: SupabaseClient, now: Date): Promise<number> {
  const own = await readClubEnablementRows([HOURLY_SWITCH], db);
  if (own.failed) { console.warn('pack chat rooms: pack_chat_hourly_right was not read, taken as off'); return 0; }
  if (!resolveClubScope(HOURLY_SWITCH, own.rows ?? [])) return 0;
  const until = Date.now() + BUDGET_MS;
  const { rows, failed } = await readEnablementRows([PACK_CHAT_SWITCH], db);
  if (failed) throw new Error('pack chat switch not read');
  if (!rows?.some((r) => r.enabled)) return 0;
  const { data, error } = await db.from('groups').select('id').order('id');
  if (error) throw new Error(`groups read failed: ${error.message}`);
  const all = ((data ?? []) as Array<{ id: string }>).map((g) => g.id);
  // Another one is first each hour, so that running out of time never leaves out the same ones.
  const from = all.length ? Math.floor(now.getTime() / 3_600_000) % all.length : 0;
  const stream = getStreamServerClient();
  const youth = sharedYouthRead(db);
  let right = 0;
  const ids = [...all.slice(from), ...all.slice(0, from)];
  const made = new Set<string>();
  for (let i = 0; i < ids.length; i += PAGE) {
    const page = await stream.queryChannels(
      { type: CHANNEL_TYPE, id: { $in: ids.slice(i, i + PAGE).map(groupChannelId) } }, [{ created_at: 1 }], { limit: PAGE, state: false, watch: false },
    );
    for (const c of page) if (c.id) made.add(c.id);
  }
  for (const id of ids) {
    if (!made.has(groupChannelId(id))) continue;
    if (Date.now() > until) { console.warn('pack chat rooms: out of time, the rest wait an hour'); break; }
    try {
      if (!(await havePackChat(db, (await packMembers(db, id)).map((m) => m.athleteId))).size) continue;
      const roster = await groupChatMembers(db, id, { youth });
      if (!roster?.complete) continue;
      const { left, readFailed } = await chatExclusions(db, id, roster.ids);
      if (readFailed) continue;
      const belong = roster.ids.filter((m) => !left.has(m));
      const having = (await withPackChat(db, { ids: belong })).ids;
      const club = await whoIsInTheClub(db, having);
      if (!club) continue;
      const inside = await currentMemberIds(stream.channel(CHANNEL_TYPE, groupChannelId(id)));
      if (!membersLeaving(inside, belong).length && !membersLeaving(having.filter((m) => club.has(m)), inside).length) continue;
      if (await syncGroupChats(db, [id])) right += 1;
    } catch (err) {
      console.warn('pack chat rooms: one was not checked', id, errorCode(err));
    }
  }
  return right;
}
