import type { SupabaseClient } from '@supabase/supabase-js';
import type { StreamChat } from 'stream-chat';
import { academyThreadRoster } from '@/lib/academy/thread-server';
import { isClosedRow } from '@/lib/auth/closed-row';
import { chatExclusions } from '@/lib/group-chat/mutes';
import { groupChatMembers } from '@/lib/group-chat/server';
import { withPackChat } from '@/lib/group-chat/switch';
import { STAFF_ROLES } from '@/lib/impersonation';
import { runChatClosed, sharedYouthRead } from '@/lib/youth/chat';
import { changeChatRecord, chatOf, type ChatRecord } from './chat-record';
import { CHANNEL_TYPE } from './constants';

const AT_ONCE = 5;
const IDS = 100;
const notThere = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === 16;

interface Me { id: string; email: string | null; status: string | null; approved: boolean | null; role: string | null; extra_roles: string[] | null; is_academy: boolean | null }
type Answer = 'yes' | 'no' | 'later' | 'unknown';

/**
 * Somebody who was removed is in the club again and opens the chats: back into the chats they were taken out of (./chat-record), with
 * no switch asked. Only where they belong today: a pack they are no longer of, a trainee they no longer coach and a chat they left
 * themselves stay closed, and so do the pack and run chats of somebody under 21, other people's runs without a staff role, and a chat
 * of a kind that is not known (counted in the log). What was not read, or not reached before `until`,
 * stays in the record for the next time. Never throws. Returns how many were put back.
 */
export async function putBackInChats(stream: StreamChat, db: SupabaseClient, athleteId: string, record: ChatRecord, until: number): Promise<number> {
  if (!record.channels.length) return 0;
  const later = new Set(record.channels);
  let back = 0;
  let unknown = 0;
  try {
    const { data, error } = await db.from('athletes').select('id, email, status, approved, role, extra_roles, is_academy').eq('id', athleteId).maybeSingle();
    const me = data as Me | null;
    if (error || !me || isClosedRow(me) || me.approved === false) return 0;

    const may = belongs(db, me, record.channels);
    // The few pack and academy chats first: there can be hundreds of runs.
    const all = [...record.channels].sort((a, b) => Number(chatOf(a).kind === 'run') - Number(chatOf(b).kind === 'run'));
    for (let i = 0; i < all.length && Date.now() < until; i += AT_ONCE) {
      await Promise.all(all.slice(i, i + AT_ONCE).map(async (id) => {
        try {
          const answer = await may(id);
          if (answer === 'later') return;
          if (answer === 'unknown') unknown += 1;
          if (answer === 'yes') { await stream.channel(CHANNEL_TYPE, id).addMembers([athleteId]); back += 1; }
          later.delete(id);
        } catch (err) { if (notThere(err)) later.delete(id); /* the chat itself is gone */ }
      }));
    }
    // Only what was settled here comes off, and off the record as it is now: a closing meanwhile may have added to it.
    const settled = new Set(record.channels.filter((id) => !later.has(id)));
    if (!(await changeChatRecord(db, athleteId, (r) => (r?.at === record.at ? { ...r, channels: r.channels.filter((id) => !settled.has(id)), back: new Date().toISOString() } : null)))) console.error('[chat] put back, and the record was not updated', { athleteId });
  } catch (err) {
    console.error('[chat] not put back in the chats', { athleteId, why: String((err as { code?: unknown } | null)?.code ?? (err as Error | null)?.name ?? 'unknown') });
  }
  if (unknown) console.warn('[chat] chats of an unknown kind, not given back', { athleteId, count: unknown });
  if (later.size) console.warn('[chat] some chats wait for the next time', { athleteId, left: later.size });
  return back;
}

/** Does this person belong in that chat today? The same rules as when each chat is opened. */
function belongs(db: SupabaseClient, me: Me, channels: string[]): (channelId: string) => Promise<Answer> {
  const once = <T>(make: () => Promise<T>) => { let p: Promise<T> | undefined; return () => (p ??= make()); };
  const staff = [me.role, ...(me.extra_roles ?? [])].some((r) => !!r && STAFF_ROLES.includes(r));
  const youth = once(() => sharedYouthRead(db));
  const mine = once(() => runChatClosed(db, me.id));
  const runs = once(async () => {
    const ids = channels.map(chatOf).filter((c) => c.kind === 'run').map((c) => c.of);
    const owner = new Map<string, string>();
    for (let i = 0; i < ids.length; i += IDS) {
      const part = ids.slice(i, i + IDS);
      const a = await db.from('athlete_activities').select('id, athlete_id').in('id', part);
      if (a.error) throw a.error;
      for (const r of (a.data ?? []) as Array<{ id: string; athlete_id: string }>) owner.set(String(r.id), r.athlete_id);
    }
    return owner;
  });
  return async (channelId) => {
    const { kind, of } = chatOf(channelId);
    if (kind === 'run') {
      const who = (await runs()).get(of);
      if (!who) return 'no';
      if (who === me.id) return (await mine()) ? 'no' : 'yes';
      return staff && !(await runChatClosed(db, who)) ? 'yes' : 'no';
    }
    if (kind === 'pack') {
      const roster = await groupChatMembers(db, of, { youth: youth() });
      if (!roster) return 'no';
      if (!roster.ids.includes(me.id)) return roster.complete ? 'no' : 'later';
      const { left, readFailed } = await chatExclusions(db, of, [me.id]);
      if (readFailed) return 'later';
      return !left.has(me.id) && (await withPackChat(db, { ids: [me.id] })).ids.length ? 'yes' : 'no';
    }
    if (kind === 'academy') {
      if (of === me.id) return me.is_academy ? 'yes' : 'no';
      const roster = await academyThreadRoster(db, of);
      return roster.ids.includes(me.id) ? 'yes' : roster.complete ? 'no' : 'later';
    }
    return 'unknown'; // a chat that no screen of ours makes: there is no rule to ask
  };
}
