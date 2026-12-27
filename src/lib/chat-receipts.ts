import type { SupabaseClient } from '@supabase/supabase-js';
import type { StreamChat } from 'stream-chat';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { isStaffRole } from '@/lib/constants';
import { AI_USER_ID } from '@/lib/stream/constants';

/**
 * THE TICKS OF A CHAT (Ofer, 26.12): "delivered" and "read" only in a chat of up to 8 people, never where somebody under 21
 * is in it, and whoever turned read receipts off neither shows nor sees them. The app decides what to draw
 * (ChatTicks.swift); this tells it what only the server knows. Asked for by the app (`receipts: true` in the body), so
 * every other client gets the answer it always got.
 */
export const SMALL_CHAT = 8;

/** One more key in `athletes.notification_prefs`; every writer there keeps the keys it does not know. Missing = on. */
export const READ_RECEIPTS_PREF = 'readReceipts';

export function readReceiptsOn(prefs: unknown): boolean {
  return !prefs || typeof prefs !== 'object' || (prefs as Record<string, unknown>)[READ_RECEIPTS_PREF] !== false;
}

export interface ChatReceipts {
  /** Whom this is about. The app shows one tick when somebody else is in the chat too. */
  people: string[];
  /** Every one of them is surely 21 or older. Never false: then there is no answer at all, so it tells nobody's age. */
  adults: true;
  /** Who turned read receipts off. */
  off: string[];
}

interface Row { id: string; role?: string | null; birth_date?: string | null; is_youth?: boolean | null; notification_prefs?: unknown }

/** Surely 21: not marked, and a birth date that says so. Staff without a birth date count as adults. */
export function surelyAdult(p: Pick<Row, 'role' | 'birth_date' | 'is_youth'>): boolean {
  if (p.role === 'u21' || isUnder21(p)) return false;
  return !!p.birth_date || isStaffRole(p.role);
}

/** null = nothing to say (too many people, nobody else, somebody who may be under 21, or a read that failed): one tick. */
export async function chatReceipts(db: SupabaseClient, ids: readonly string[]): Promise<ChatReceipts | null> {
  const people = [...new Set(ids)].filter((id) => id && id !== AI_USER_ID);
  if (people.length < 2 || people.length > SMALL_CHAT) return null;
  try {
    const { data, error } = await db.from('athletes').select('id, role, birth_date, is_youth, notification_prefs').in('id', people);
    if (error || !data) return null;
    const rows = data as unknown as Row[];
    if (!people.every((id) => rows.some((r) => r.id === id && surelyAdult(r)))) return null;
    return {
      people, adults: true,
      off: rows.filter((r) => !readReceiptsOn(r.notification_prefs)).map((r) => r.id),
    };
  } catch {
    return null;
  }
}

type MemberList = Pick<ReturnType<StreamChat['channel']>, 'queryMembers'>;

/** The same for a chat whose people only Stream knows (the run chat: every staff member who opened it stays in it). */
export async function channelReceipts(db: SupabaseClient, channel: MemberList): Promise<ChatReceipts | null> {
  try {
    // One more than the largest small chat and the AI coach: enough to tell that it is too big.
    const { members } = await channel.queryMembers({}, [], { limit: SMALL_CHAT + 2 });
    const ids = (members ?? []).map((m) => m.user_id || m.user?.id || '');
    return ids.every(Boolean) ? await chatReceipts(db, ids) : null;
  } catch {
    return null;
  }
}
