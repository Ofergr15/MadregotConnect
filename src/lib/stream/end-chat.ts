import type { SupabaseClient } from '@supabase/supabase-js';
import type { Channel, StreamChat } from 'stream-chat';
import { recentlySynced } from '@/lib/group-chat/logic';
import { changeChatRecord, dropChatRecord, readChatRecord } from './chat-record';
import { chatClosesOn } from './closes-switch';
import { CHANNEL_TYPE, getStreamServerClient } from './server';

// Behind `removed_member_chat_closes`, off by default: off = Stream is not called at all, and nothing here happens.
//
// Leaving the club ends the chat session. The phone talks to Stream directly with a token that has
// no expiry, so refusing the person on our own routes does not stop a phone that already holds one.
//
//  1. Their tokens are revoked. Stream refuses every token issued before the time written on the
//     user, and one with no `iat` too: that is every token minted before /api/run-chat/token added it.
//  2. They leave every channel they are in. No message is deleted.
//
// Every channel is written down BEFORE they leave it (./chat-record). Not written = they stay in it, with no token that works, and the
// log says so.
// Coming back: the token route reads that record, so the new token has a time on it and they are put back (./chat-return),
// also when the switch was turned off since.

/** Stream caps queryChannels at 30 per call. */
const PAGE = 30;
const MAX_CHANNELS = 1000;
const AT_ONCE = 5;
/** Staff wait for this inside their own request. */
const BUDGET_MS = 8000;

/** Stream's "does not exist" (a person who never opened a chat, a channel deleted meanwhile): nothing to end. */
const notThere = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === 16;
/** Kind only: a Stream error carries the whole request. */
const kind = (err: unknown): string => String((err as { code?: unknown } | null)?.code ?? (err as Error | null)?.name ?? 'unknown');

/** Asked again while the work goes on: somebody let back in meanwhile keeps their chats. */
export type StillRemoved = () => Promise<'yes' | 'back' | 'not read'>;

/**
 * The work itself, for one person who was removed. No switch is asked here: see the two callers. Never throws; what went wrong is
 * added to `failed`. Safe to repeat. `keep: false` = nothing is written down, for a deleted account, which cannot come back.
 * `still` is asked before each page and once more at the end; `returned` = they are in the club again, and the caller puts them back.
 */
export async function closeChatsOf(
  stream: StreamChat, db: SupabaseClient, athleteId: string, failed: string[], opts: { until: number; keep?: boolean; still?: StillRemoved },
): Promise<{ left: number; returned: boolean }> {
  const { until, keep = true, still = async () => 'yes' as const } = opts;
  const now = new Date();
  const at = now.toISOString();
  // Only what this run adds, onto the record as it is then: never this run's own older list. Nothing comes off here, also not a chat whose
  // leaving failed: Stream may have done it and answered too late. Being put back in a chat they never left changes nothing.
  const note = (fresh: string[]) => changeChatRecord(db, athleteId, (r) => ({ at, channels: [...new Set([...(r?.channels ?? []), ...fresh])] }));
  const before = keep ? await readChatRecord(db, athleteId) : null;
  const written = !keep || (before !== 'failed' && (await note([])));

  // Also when nothing could be written down: the phone's token ends with the membership. The chats themselves wait for the record.
  let known = true;
  try { await stream.revokeUserToken(athleteId, now); } catch (err) { if (notThere(err)) known = false; else failed.push(`revoke ${kind(err)}`); }
  if (!written) { failed.push(before === 'failed' ? 'record not read' : 'record not written'); return { left: 0, returned: false }; }
  let returned = false;
  const gone = async () => {
    const answer = await still();
    if (answer === 'back') returned = true;
    if (answer === 'not read') failed.push('member not read');
    return answer === 'yes';
  };
  const out = new Set<string>();
  const stayed = new Set<string>();
  try {
    // A page is left before the next one is asked for, so running out of time still leaves something
    // done. By creation time and not by offset: leaving a channel moves the ones after it.
    const seen = new Set<string>();
    let from: string | null = null;
    let all = false;
    let ended = false;
    while (!all && seen.size < MAX_CHANNELS && Date.now() < until) {
      if (!(await gone())) { ended = true; break; }
      const page: Channel[] = await stream.queryChannels(
        { type: CHANNEL_TYPE, members: { $in: [athleteId] }, ...(from ? { created_at: { $gte: from } } : {}) },
        [{ created_at: 1 }], { limit: PAGE, state: false, watch: false },
      );
      const fresh = page.flatMap((c) => (c.id && !seen.has(c.id) ? [c.id] : []));
      if (keep && fresh.length && !(await note(fresh))) { failed.push('record not written'); ended = true; break; }
      for (let i = 0; i < fresh.length; i += AT_ONCE) {
        const some = fresh.slice(i, i + AT_ONCE);
        if (Date.now() >= until) { some.forEach((id) => stayed.add(id)); continue; }
        await Promise.all(some.map(async (id) => {
          try { await stream.channel(CHANNEL_TYPE, id).removeMembers([athleteId]); out.add(id); } catch (err) {
            if (notThere(err)) return;
            stayed.add(id);
            failed.push(`channel ${kind(err)}`);
          }
        }));
      }
      for (const id of fresh) seen.add(id);
      all = page.length < PAGE;
      const last = page[page.length - 1]?.data?.created_at;
      from = last ? new Date(last).toISOString() : null;
      if (!all && (!fresh.length || !from)) break; // no way forward: not all of them, said below
    }
    if (!all && !ended) failed.push(`stopped after ${seen.size} channels`);
  } catch (err) { if (!notThere(err)) failed.push(`channels ${kind(err)}`); }
  if (!returned) await gone();
  // Back meanwhile: their new token may have taken a chat off the record just before this run took them out of it. Written down again.
  if (returned && keep && out.size && !(await note([...out]))) failed.push('record not written');
  // They never opened a chat: there is no token and no channel to remember.
  if (keep && !known && !before && !out.size && !stayed.size && !failed.length) await dropChatRecord(db, athleteId);
  if (Date.now() >= until) failed.push('out of time');
  // They may be back in a minute, with the same people as before: the next open of a pack chat checks its room.
  recentlySynced.clear();
  return { left: out.size, returned };
}

/**
 * Best effort, after the removal is written: never throws, and gives up after BUDGET_MS. A failure
 * is logged with the athlete id. True = the tokens are revoked and no channel is left, or the switch is off.
 */
export async function endChatSession(athleteId: string, db: SupabaseClient): Promise<boolean> {
  if (!(await chatClosesOn(db))) return true;
  let stream: ReturnType<typeof getStreamServerClient>;
  try { stream = getStreamServerClient(); } catch { return true; /* Stream not configured: no chat to end */ }

  const failed: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => { timer = setTimeout(() => { failed.push('out of time'); resolve(); }, BUDGET_MS); });
  await Promise.race([closeChatsOf(stream, db, athleteId, failed, { until: Date.now() + BUDGET_MS }).then(() => undefined), late]);
  clearTimeout(timer);
  recentlySynced.clear();
  if (failed.length) console.error('[chat] session of a removed member not fully ended', { athleteId, failed: [...new Set(failed)] });
  return failed.length === 0;
}
