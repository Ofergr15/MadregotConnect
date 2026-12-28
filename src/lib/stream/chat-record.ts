import type { SupabaseClient } from '@supabase/supabase-js';

// Which chats a removed member was taken out of, so that they get them back when they return (./chat-return), whatever
// `removed_member_chat_closes` says by then. `app_settings`, key `chats_closed:<person>`: channel ids and times only, no name and no word.
// The row stays after they are back, with no channels in it: Stream refuses their older tokens for good, so every new one needs a time on it.
// It goes when the account is deleted (lib/account/stored-ids).

export interface ChatRecord {
  /** When the chats were closed. Every token from before is refused. */
  at: string;
  /** Taken out of these, and not back in them yet. */
  channels: string[];
  /** When they were put back. */
  back?: string;
}

export const chatRecordKey = (athleteId: string) => `chats_closed:${athleteId.toLowerCase()}`;

const parse = (value: string | null): ChatRecord | 'failed' => {
  try {
    const v = JSON.parse(value ?? 'null') as Partial<ChatRecord> | null;
    if (typeof v?.at !== 'string' || !Array.isArray(v.channels)) return 'failed';
    return { at: v.at, channels: v.channels.filter((c): c is string => typeof c === 'string'), ...(typeof v.back === 'string' ? { back: v.back } : {}) };
  } catch { return 'failed'; }
};

/** 'failed' = not known. Null = their chats were never closed. */
export async function readChatRecord(db: SupabaseClient, athleteId: string): Promise<ChatRecord | null | 'failed'> {
  try {
    const { data, error } = await db.from('app_settings').select('value').eq('key', chatRecordKey(athleteId)).maybeSingle();
    if (error) return 'failed';
    return data ? parse((data as { value: string | null }).value) : null;
  } catch { return 'failed'; }
}

const TRIES = 5;
/**
 * Changes the record as it is at that moment, and only while nobody else changed it since it was read: a closing and a return can run at
 * the same time, and neither may write its older list over the other's. `change` gives null = leave it. False = not written.
 */
export async function changeChatRecord(db: SupabaseClient, athleteId: string, change: (now: ChatRecord | null) => ChatRecord | null): Promise<boolean> {
  const key = chatRecordKey(athleteId);
  try {
    for (let i = 0; i < TRIES; i += 1) {
      const { data, error } = await db.from('app_settings').select('value, updated_at').eq('key', key).maybeSingle();
      if (error) return false;
      const row = data as { value: string | null; updated_at: string | null } | null;
      const now = row ? parse(row.value) : null;
      if (now === 'failed') return false;
      const next = change(now);
      if (!next) return true;
      const value = JSON.stringify(next);
      if (!row) {
        const { error: refused } = await db.from('app_settings').insert({ key, value, updated_at: new Date().toISOString() });
        if (!refused) return true;
        if ((refused as { code?: string }).code !== '23505') return false;
        continue; // somebody wrote the first one meanwhile
      }
      // Always a later time than the one before: it is how the next writer sees that this one was here.
      const updated_at = new Date(Math.max(Date.now(), (Date.parse(row.updated_at ?? '') || 0) + 1)).toISOString();
      const mine = db.from('app_settings').update({ value, updated_at }).eq('key', key);
      const { data: done, error: refused } = await (row.updated_at ? mine.eq('updated_at', row.updated_at) : mine.is('updated_at', null)).select('key');
      if (refused) return false;
      if ((done as unknown[] | null)?.length) return true;
    }
  } catch { /* not written */ }
  return false;
}

export async function dropChatRecord(db: SupabaseClient, athleteId: string): Promise<void> {
  try { await db.from('app_settings').delete().eq('key', chatRecordKey(athleteId)); } catch { /* an empty record harms nobody */ }
}

export type ChatKind = 'pack' | 'run' | 'academy' | 'other';
const ID = '([0-9a-z-]+)';
const KINDS: ReadonlyArray<[ChatKind, RegExp]> = [['pack', new RegExp(`^academy-pack-${ID}$`, 'i')], ['academy', new RegExp(`^academy-${ID}$`, 'i')], ['run', new RegExp(`^run-${ID}$`, 'i')]];
/** What kind of chat this is, and the id of its pack, its trainee or its run. */
export function chatOf(channelId: string): { kind: ChatKind; of: string } {
  for (const [kind, re] of KINDS) { const m = re.exec(channelId); if (m) return { kind, of: m[1] }; }
  return { kind: 'other', of: channelId };
}
