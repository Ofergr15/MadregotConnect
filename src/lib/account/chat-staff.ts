import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { SelfDeleteResult } from '@/lib/account/self-delete';
import { channelsKey } from '@/lib/account/chat-erase';
import { notifyStaff } from '@/lib/notifications/staff';

// What the staff hear when a member deletes their account and the chats (lib/account/chat-erase) are not finished.
// Fixed labels and ids only: never a name, a word from a chat, or what Stream or the database answered.

/** One notice per matter, however often the member taps again. */
const ONCE_MS = 30 * 24 * 60 * 60 * 1000;
/** `app_settings` key: how many times in a row the chats stopped this member's deletion. */
export const stopsKey = (athleteId: string) => `account_delete_stops:${athleteId}`;

const short = (items: string[]) => `${items.slice(0, 5).join(', ')}${items.length > 5 ? ', …' : ''}`;

/** Part of a chat could not be erased, for good. Somebody has to finish it by hand. Every id is in the log. */
async function tellWhatIsLeft(athleteId: string, left: string[]) {
  console.error(`[account/delete] ${athleteId}: chat items left:`, left.join(', '));
  try {
    await notifyStaff({
      kind: 'account_delete_request',
      url: '/dashboard/settings',
      tag: `account-deleted-chats-${athleteId}`,
      category: 'management',
      objectId: `chats-left-${athleteId}-${createHash('sha1').update([...left].sort().join()).digest('hex').slice(0, 12)}`,
      dedupWindowMs: ONCE_MS,
      copy: (locale) => locale === 'en'
        ? { title: 'Account deletion: chat items left', body: `${left.length} could not be erased and need the technical team. Account ${athleteId}: ${short(left)}` }
        : { title: 'מחיקת חשבון: נשארו פריטים בצ׳אט', body: `לא נמחקו: ${left.length}. צריך טיפול של הצוות הטכני. חשבון ${athleteId}: ${short(left)}` },
    });
  } catch { /* it is in the log */ }
}

/**
 * Stopped again: the member tried more than once and still has an account. The first stop is only logged, a retry usually
 * finishes. From the second on every stop asks for the notice; notifyStaff sends it once, and again only if it was never written.
 */
async function countStop(db: SupabaseClient, athleteId: string, failed: string[]) {
  const key = stopsKey(athleteId);
  let stops: number | null = null;   // null = cannot be counted: better a notice too many than nobody knowing
  try {
    const { data, error } = await db.from('app_settings').select('value').eq('key', key).maybeSingle();
    if (!error) {
      const n = (Number((data as { value?: string } | null)?.value) || 0) + 1;
      const { error: e } = await db.from('app_settings').upsert({ key, value: String(n), updated_at: new Date().toISOString() }, { onConflict: 'key' });
      if (!e) stops = n;
    }
  } catch { /* not counted */ }
  if (stops !== null && stops < 2) return;
  try {
    await notifyStaff({
      kind: 'account_delete_request',
      url: '/dashboard/settings',
      tag: `account-delete-stopped-${athleteId}`,
      category: 'management',
      objectId: `chats-stopped-${athleteId}`,
      dedupWindowMs: ONCE_MS,
      copy: (locale) => locale === 'en'
        ? { title: 'Account deletion is stuck', body: `A member tried to delete their account more than once, and erasing their chats did not finish. Needs the technical team. Account ${athleteId}: ${short(failed)}` }
        : { title: 'מחיקת חשבון נתקעה', body: `ניסיון חוזר למחוק חשבון נעצר, כי מחיקת הצ׳אטים לא הסתיימה. צריך טיפול של הצוות הטכני. חשבון ${athleteId}: ${short(failed)}` },
    });
  } catch { /* it is in the log */ }
}

/** After every run, finished or not. With the chats not asked for (self-delete.ts) there is no `chats` in the result, and nothing happens here. */
export async function reportChats(db: SupabaseClient, athleteId: string, r: SelfDeleteResult): Promise<void> {
  if (!r.chats) return;
  if (r.chatsLeft?.length) await tellWhatIsLeft(athleteId, r.chatsLeft);
  const stopped = r.failed.filter((f) => f.startsWith('chats: '));
  if (stopped.length) await countStop(db, athleteId, stopped);
  else if (r.ok) {
    try { await db.from('app_settings').delete().in('key', [stopsKey(athleteId), channelsKey(athleteId)]); } catch { /* a counter and a list of channels, nothing more */ }
  }
}
