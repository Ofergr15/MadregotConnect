import type { SupabaseClient } from '@supabase/supabase-js';
import type { StreamChat } from 'stream-chat';
import { groupChannelId, groupRosters } from '@/lib/group-chat/server';
import { settingsForMember } from '@/lib/group-chat/mutes';
import { CHANNEL_TYPE, getStreamServerClient, upsertStreamUsersFromAthletes } from '@/lib/stream/server';
import { withTimeout } from '@/lib/with-timeout';

/**
 * A removed member and the chat. Chat tokens have no expiry and the client talks to Stream directly,
 * so refusing them on our own routes is not enough: removal also revokes every token issued so far and
 * takes them out of the club and pack rooms. Messages and the Stream user stay.
 *
 * Never fails the removal. The work is written down FIRST (`chat_cut:<athleteId>` in app_settings), so
 * a Stream outage, a timeout or a killed function is finished by the 5-minute tick (retryChatCuts).
 *
 *   done     — cut now
 *   retrying — not yet; written down, the tick repeats it until it works
 *   failed   — not cut AND not written down: the staff screen has to say so
 *   off      — no Stream keys here, so there is no chat
 */
export type ChatCut = 'done' | 'retrying' | 'failed' | 'off';

export const CHAT_CUT_PREFIX = 'chat_cut:';
const NOTE_MS = 2_000;
const CUT_MS = 4_000;
/** Stream returns at most 30 channels a query. */
const PAGE = 30;

const configured = () => !!process.env.STREAM_API_KEY && !!process.env.STREAM_API_SECRET;
/** The message only: a Stream error object carries the request, headers included. */
const why = (err: unknown) => String((err as { message?: unknown } | null)?.message ?? err);

const noSuchRoom = (err: unknown) => (err as { code?: number } | null)?.code === 16 || /does not exist|not found|can't find/i.test(why(err));

/** Idempotent. Throws when anything is left to do. Stops between steps once its time is up. */
async function cut(stream: StreamChat, db: SupabaseClient, athleteId: string, deadline: number): Promise<void> {
  const inTime = () => { if (Date.now() > deadline) throw new Error('out of time'); };
  const { users } = await stream.queryUsers({ id: athleteId });
  if (!users.length) return; // never opened a chat: no token, no room
  inTime();
  await stream.revokeUserToken(athleteId);
  const { data, error } = await db.from('groups').select('id');
  if (error) throw new Error(`groups read failed: ${error.message}`);
  const rooms = ((data || []) as Array<{ id: string }>).map((g) => groupChannelId(g.id));
  for (let i = 0; i < rooms.length; i += PAGE) {
    inTime();
    const mine = await stream.queryChannels(
      { type: CHANNEL_TYPE, id: { $in: rooms.slice(i, i + PAGE) }, members: { $in: [athleteId] } }, [],
      { limit: PAGE, state: false, watch: false, presence: false },
    );
    for (const room of mine) { inTime(); await room.removeMembers([athleteId]); }
  }
}

/** Out of the club right now? No row = deleted for good, which is a removal too. Throws on a failed read. */
async function isOut(db: SupabaseClient, athleteId: string): Promise<boolean> {
  const { data, error } = await db.from('athletes').select('status').eq('id', athleteId).maybeSingle();
  if (error) throw new Error(`athlete not read: ${error.message}`);
  return !data || (data as { status: string | null }).status === 'removed';
}

/**
 * The cut, then the status AGAIN: staff can restore somebody while it runs, and it would then empty the
 * rooms of a member who is back. A restore after that second read puts them back itself (rejoinChat).
 */
async function cutInTime(db: SupabaseClient, athleteId: string): Promise<void> {
  await withTimeout(cut(getStreamServerClient(), db, athleteId, Date.now() + CUT_MS), CUT_MS, 'chat cut');
  if (!(await withTimeout(isOut(db, athleteId), NOTE_MS, 'status after the cut'))) await backIn(db, athleteId);
}

async function backIn(db: SupabaseClient, athleteId: string): Promise<void> {
  if (!(await rejoinChat(db, athleteId))) throw new Error('restored meanwhile, not back in the rooms yet');
}

/** Only the note this work was done for: a later removal writes its own. */
const dropNote = async (db: SupabaseClient, key: string, value: string) => {
  try { await db.from('app_settings').delete().eq('key', key).eq('value', value); } catch { /* repeated by the tick: harmless */ }
};

/** Call it AFTER the row is marked removed (or deleted): from then on no new token is issued. Never throws. */
export async function cutChat(db: SupabaseClient, athleteId: string): Promise<ChatCut> {
  if (!configured()) return 'off';
  const key = `${CHAT_CUT_PREFIX}${athleteId}`;
  const at = new Date().toISOString();
  let noted = false;
  try {
    const write = async () => db.from('app_settings').upsert({ key, value: at, updated_at: at }, { onConflict: 'key' });
    noted = !(await withTimeout(write(), NOTE_MS, 'chat cut note')).error;
  } catch { /* told below, if the cut fails too */ }
  try {
    await cutInTime(db, athleteId);
  } catch (err) {
    console.error('[chat-cut] not done at removal', { athleteId, retried: noted, why: why(err) });
    return noted ? 'retrying' : 'failed';
  }
  if (noted) await dropNote(db, key, at);
  return 'done';
}

/** The tick: finish the cuts that did not work at removal. Somebody restored meanwhile is put back in the rooms a half-done cut took. */
export async function retryChatCuts(db: SupabaseClient, limit = 3): Promise<{ done: number; failed: string[] }> {
  const out = { done: 0, failed: [] as string[] };
  if (!configured()) return out;
  const { data, error } = await db.from('app_settings').select('key, value').like('key', `${CHAT_CUT_PREFIX}%`)
    .order('updated_at', { ascending: true }).limit(limit);
  if (error) throw new Error(`chat cuts not read: ${error.message}`);
  for (const note of (data || []) as Array<{ key: string; value: string }>) {
    const athleteId = note.key.slice(CHAT_CUT_PREFIX.length);
    try {
      if (await isOut(db, athleteId)) { await cutInTime(db, athleteId); out.done++; } else await backIn(db, athleteId);
      await dropNote(db, note.key, note.value);
    } catch (err) {
      out.failed.push(`${athleteId}: ${why(err)}`);
      // To the back of the queue, so one that keeps failing does not hold up the others.
      try { await db.from('app_settings').update({ updated_at: new Date().toISOString() }).eq('key', note.key); } catch { /* same place, then */ }
    }
  }
  return out;
}

/**
 * Restored: back into the rooms they belong to, except one they left themselves. Best effort: opening a
 * chat adds them too, but that sync is skipped for 5 minutes when the same people were in the room
 * before, which is exactly a removal undone at once. Their old token stays dead; the next one works.
 * False = not (all) done. Never throws.
 */
export async function rejoinChat(db: SupabaseClient, athleteId: string): Promise<boolean> {
  if (!configured()) return true;
  try {
    await withTimeout((async () => {
      const stream = getStreamServerClient();
      const { data, error } = await db.from('groups').select('id');
      if (error) throw new Error(`groups read failed: ${error.message}`);
      const [rosters, settings] = await Promise.all([
        groupRosters(db, ((data || []) as Array<{ id: string }>).map((g) => g.id)), settingsForMember(db, athleteId),
      ]);
      const mine = [...rosters].filter(([id, ids]) => ids?.includes(athleteId) && !settings.get(id)?.leftAt).map(([id]) => id);
      if (!mine.length) return;
      await upsertStreamUsersFromAthletes(stream, db, [athleteId]);
      const added = await Promise.allSettled(mine.map((id) => stream.channel(CHANNEL_TYPE, groupChannelId(id)).addMembers([athleteId])));
      // A group whose chat nobody opened yet has no room to join; its first open adds them.
      const failed = added.find((r): r is PromiseRejectedResult => r.status === 'rejected' && !noSuchRoom(r.reason));
      if (failed) throw failed.reason;
    })(), CUT_MS, 'chat rejoin');
    return true;
  } catch (err) {
    console.warn('[chat-cut] rejoin left to the next open', { athleteId, why: why(err) });
    return false;
  }
}
