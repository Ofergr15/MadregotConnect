import type { SupabaseClient } from '@supabase/supabase-js';
import type { StreamChat } from 'stream-chat';
import { CHANNEL_TYPE } from '@/lib/stream/constants';
import { sharedYouthRead } from '@/lib/youth/chat';
import { chatExclusions } from './mutes';
import { withPackChat } from './switch';
import { currentMemberIds, groupChannelId, groupChatMembers, membersLeaving, ROOM_OWNER, whoIsInTheClub } from './server';

// One-off: take out of every pack chat whoever should not be in it any more. Opening a chat does the same for that one
// chat; a chat nobody opens keeps a person who is under 21, who left, or who is no longer in the pack, and their phone
// can go on reading it straight from Stream. It only takes people OUT: it adds nobody and opens no chat.
// CLI: scripts/sync-pack-chats.mts. Counts only are printed, never a name or an id.

export interface PackChatSyncPlan {
  packs: number;
  /** Packs whose chat was never opened: nothing to do. */
  noChat: number;
  /** Packs that could not be read in full: left alone. */
  notRead: number;
  /** Belong and are not in the room; the next open of the chat adds them. */
  missing: number;
  /** Under 21, or no birth date to tell it from. */
  under21: number;
  left: number;
  notInPack: number;
  /** In the room and of the pack, and the pack chat is not switched on for them: they stay. */
  noSwitch: number;
  /** Rooms opened before the server was their owner (ROOM_OWNER): a member of the club is, for Stream. */
  ownedByMember: number;
  removals: Array<{ groupId: string; ids: string[] }>;
}

const PAGE = 30;
const REMOVE_AT_ONCE = 100;
export const removalCount = (p: PackChatSyncPlan): number => p.removals.reduce((n, r) => n + r.ids.length, 0);

/** READ ONLY. Throws when the list of packs or who is under 21 was not read: a dry run never says "0" because a read failed. */
export async function planPackChatSync(db: SupabaseClient, stream: StreamChat): Promise<PackChatSyncPlan> {
  const { data, error } = await db.from('groups').select('id');
  if (error) throw new Error(`groups read failed: ${error.message}`);
  const groups = ((data ?? []) as Array<{ id: string }>).map((g) => g.id);
  const youth = sharedYouthRead(db);
  const young = await youth;
  const open = new Set<string>();
  let ownedByMember = 0;
  for (let i = 0; i < groups.length; i += PAGE) {
    const page = await stream.queryChannels(
      { type: CHANNEL_TYPE, id: { $in: groups.slice(i, i + PAGE).map(groupChannelId) } }, [{ created_at: 1 }],
      { limit: PAGE, state: false, watch: false },
    );
    for (const c of page) {
      if (!c.id) continue;
      open.add(c.id);
      const owner = (c.data as { created_by?: { id?: string } | null } | undefined)?.created_by?.id;
      if (owner && owner !== ROOM_OWNER) ownedByMember += 1;
    }
  }
  const plan: PackChatSyncPlan = { packs: groups.length, noChat: 0, notRead: 0, missing: 0, under21: 0, left: 0, notInPack: 0, noSwitch: 0, ownedByMember, removals: [] };
  for (const groupId of groups) {
    if (!open.has(groupChannelId(groupId))) { plan.noChat += 1; continue; }
    try {
      const roster = await groupChatMembers(db, groupId, { youth });
      const { left, readFailed } = await chatExclusions(db, groupId, roster?.ids ?? []);
      if (!roster?.complete || readFailed) { plan.notRead += 1; continue; }
      const having = new Set((await withPackChat(db, roster)).ids);
      const room = roster.ids.filter((id) => !left.has(id));
      const club = await whoIsInTheClub(db, room);
      if (!club) { plan.notRead += 1; continue; }
      const now = await currentMemberIds(stream.channel(CHANNEL_TYPE, groupChannelId(groupId)));
      const ids = membersLeaving(now, room);
      plan.missing += membersLeaving(room.filter((id) => having.has(id) && club.has(id)), now).length;
      plan.noSwitch += now.filter((id) => room.includes(id) && !having.has(id)).length;
      for (const id of ids) plan[young.has(id) ? 'under21' : left.has(id) ? 'left' : 'notInPack'] += 1;
      if (ids.length) plan.removals.push({ groupId, ids });
    } catch {
      plan.notRead += 1;
    }
  }
  return plan;
}

export async function applyPackChatSync(stream: StreamChat, plan: PackChatSyncPlan): Promise<{ removed: number; failedChats: number }> {
  let removed = 0, failedChats = 0;
  for (const { groupId, ids } of plan.removals) {
    try {
      const channel = stream.channel(CHANNEL_TYPE, groupChannelId(groupId));
      for (let i = 0; i < ids.length; i += REMOVE_AT_ONCE) {
        const some = ids.slice(i, i + REMOVE_AT_ONCE);
        await channel.removeMembers(some);
        removed += some.length;
      }
    } catch { failedChats += 1; }
  }
  return { removed, failedChats };
}

/** Exit code: 0 done, 1 something was not read or not done, 2 not confirmed. */
export async function runPackChatSyncCli(p: {
  db: SupabaseClient; stream: StreamChat; argv: readonly string[]; log: (line: string) => void; ask: (question: string) => Promise<string>;
}): Promise<number> {
  const unknown = p.argv.filter((a) => a !== '--execute');
  if (unknown.length) { p.log('Unknown option. Only --execute exists; without it this is a dry run.'); return 1; }
  let plan: PackChatSyncPlan;
  try { plan = await planPackChatSync(p.db, p.stream); } catch { p.log('Not read in full. Nothing was changed.'); return 1; }
  const n = removalCount(plan);
  p.log(`packs: ${plan.packs} | chat never opened: ${plan.noChat} | not read, left alone: ${plan.notRead}`);
  p.log(`to take out: ${n} in ${plan.removals.length} chats | under 21 or no birth date: ${plan.under21} | left the chat: ${plan.left} | no longer in the pack: ${plan.notInPack}`);
  p.log(`belong and are not in the room (added at the next open, not by this script): ${plan.missing} | in the room without the chat, they stay: ${plan.noSwitch}`);
  if (plan.ownedByMember) p.log(`chats whose owner at Stream is a member and not the server: ${plan.ownedByMember}`);
  if (!p.argv.includes('--execute')) { p.log('DRY RUN: nothing was changed.'); return plan.notRead ? 1 : 0; }
  if (!n) { p.log('Nobody to take out.'); return plan.notRead ? 1 : 0; }
  if ((await p.ask(`This takes ${n} people out of their chat. Type ${n} to go on: `)).trim() !== String(n)) { p.log('Not confirmed. Nothing was changed.'); return 2; }
  const done = await applyPackChatSync(p.stream, plan);
  p.log(`taken out: ${done.removed} | chats that failed: ${done.failedChats}`);
  return done.failedChats || plan.notRead ? 1 : 0;
}
