import type { createServerClient } from '@/lib/supabase/server';
import { isFeatureEnabled } from '@/lib/features/server';
import { withTimeout } from '@/lib/with-timeout';

/** On the row of a one-day session's copy that Garmin would not take off, or did not say is gone (lib/day-session/watch.ts). It has its date. */
export const REPLACED_LATER = 'replaced by a later send, not confirmed gone';

/** On the row of an earlier copy that is off the watch, when the send that took it off then failed (lib/garmin/push-week.ts). */
export const REPLACED = 'replaced by a push that then failed';

/** The question comes before every send: a slow answer must not hold one up. */
const READ_LIMIT_MS = 2000;

/**
 * `watch_new_before_old`: a Garmin send puts the new workout on the account first and takes the earlier one off after
 * (lib/garmin/push-week.ts). Asked for the runner it goes to. Not read, or not within two seconds = off, the order as it always was.
 */
export async function newBeforeOld(db: ReturnType<typeof createServerClient>, athleteId: string): Promise<boolean> {
  try {
    return (await withTimeout(isFeatureEnabled('watch_new_before_old', athleteId, db), READ_LIMIT_MS, 'watch_new_before_old')) === true;
  } catch {
    return false;
  }
}
