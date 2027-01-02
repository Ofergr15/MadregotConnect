// Private messages between two members (migration 471, switch `native_member_chat`). Pure rules; the reads are in ./server.
import { isUnder21 } from '@/lib/athletes/injury-right';
import { isU21 } from '@/lib/academy/u21';

export const MEMBER_CHAT_TABLE = 'member_messages';
export const MEMBER_TEXT_MAX = 2000;
export const MEMBER_PAGE = 50;
export const PER_MINUTE = 20;
export const PER_HOUR = 200;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One conversation: the two ids, the smaller first (the table checks the same). */
export const pairKey = (a: string, b: string) => [a.toLowerCase(), b.toLowerCase()].sort().join(':');

export interface PersonRow {
  id: string; name: string | null; avatar_url?: string | null; group_id?: string | null; status?: string | null; approved?: boolean | null;
  role?: string | null; extra_roles?: string[] | null; is_academy?: boolean | null; is_youth?: boolean | null; birth_date?: string | null;
}

export type Standing = 'ok' | 'not_member' | 'under_21' | 'birth_date_needed';

/**
 * May this person have private conversations at all? An active, approved member who is surely 21 or more. Under 21 is a
 * closed world, and a missing birth date is not known to be an adult, as everywhere (lib/academy/surely-adult).
 */
export function standingOf(p: PersonRow | null | undefined): Standing {
  if (!p || p.status !== 'active' || p.approved === false) return 'not_member';
  if (isU21(p) || isUnder21(p)) return 'under_21';
  return p.birth_date ? 'ok' : 'birth_date_needed';
}

export interface MessageRow {
  id: string; sender_id: string; recipient_id: string; body: string; created_at: string;
  held?: boolean | null; read_at?: string | null; delivered_at?: string | null;
}
export type Receipt = 'sent' | 'delivered' | 'read';
export interface MemberMessage { id: string; mine: boolean; text: string; at: string; receipt?: Receipt }

/**
 * How far the caller's own message got. `held` is always `sent`: whoever was blocked sees what a phone that is off looks like.
 * `showsRead` false (one of the two turned read receipts off): a reading is not told, also not as a delivery.
 */
export function receiptOf(r: MessageRow, showsRead: boolean): Receipt {
  if (r.held) return 'sent';
  if (r.read_at && showsRead) return 'read';
  return r.delivered_at ? 'delivered' : 'sent';
}

/** `receipt` is on the caller's own messages only. */
export const toMessage = (r: MessageRow, me: string, showsRead = false): MemberMessage => ({
  id: r.id, mine: r.sender_id === me, text: r.body, at: new Date(r.created_at).toISOString(),
  ...(r.sender_id === me ? { receipt: receiptOf(r, showsRead) } : {}),
});

/** Seconds to wait, or null. `sent` = the times of the sender's own messages in the last hour. */
export function retryAfter(sent: readonly string[], now: number): number | null {
  const at = sent.map((s) => Date.parse(s)).sort((a, b) => b - a);
  const wait = (limit: number, window: number) => {
    const inside = at.filter((t) => now - t < window);
    return inside.length < limit ? null : Math.max(1, Math.ceil((inside[limit - 1] + window - now) / 1000));
  };
  return wait(PER_HOUR, 3_600_000) ?? wait(PER_MINUTE, 60_000);
}
