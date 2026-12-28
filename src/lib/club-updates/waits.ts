import { uniqueMentionedAthleteIds } from '@/lib/feed/mentions';
import { errorCode } from '@/lib/errors/swallowed';
import { isLate, readHeld, watchMessageHeld } from '@/lib/notifications/send-approval';
import type { createServerClient } from '@/lib/supabase/server';

/** Item 142, for an answer that goes out before the push: will it wait for an approval? A breaking update, or one that tags several. */
export const updateWaits = async (body: string, breaking: boolean, authorId: string): Promise<{ messageWaits?: true }> =>
  ((breaking || uniqueMentionedAthleteIds(body, authorId).length > 1) && (await watchMessageHeld()) ? { messageWaits: true } : {});

/** The update was deleted: did its push still wait for an approval? Then it never goes (send-approval-still.ts). Not read = not known, so no. */
export async function pushStillWaits(db: ReturnType<typeof createServerClient>, id: string): Promise<boolean> {
  if (!(await watchMessageHeld())) return false;
  try {
    return (await readHeld(db)).some(({ held: h }) => h.group === `captured:club_update:/updates?u=${id}` && (h.state === 'approved' || (h.state === 'waiting' && !isLate(h, Date.now()))));
  } catch (err) { console.warn('[club-updates] whether the push still waits was not read:', errorCode(err)); return false; }
}
