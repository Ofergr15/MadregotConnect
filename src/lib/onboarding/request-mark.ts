import { isSyntheticAuthEmail } from '@/lib/auth/athlete-identity';
import { keyed } from '@/lib/join-flow/limits';

/**
 * A mark of who a waiting request (or a member's row that waits, with its `name` as `full_name`) is from, for a screen that approves and shows no address. It goes out with the list and
 * comes back with the approval; another mark by then = the sender corrected the address or the name (409 `request-changed`).
 *
 * A keyed hash: nothing can be read from it, and an address cannot be tested against it. The row keeps no "changed at", and a
 * corrected row keeps its id, so this is made from what was corrected. No key on the server = no mark, and nothing is checked.
 *
 * Somebody who came through Strava is mailed at the address they left on the waiting screen (`notify_email`), so that one is
 * in their mark too. Not read (undefined) = no mark: it would never fit.
 */
export function requestMark(r: { id: string; email?: unknown; full_name?: unknown; notify_email?: unknown }): string | null {
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const viaStrava = isSyntheticAuthEmail(text(r.email));
  if (viaStrava && r.notify_email === undefined) return null;
  try {
    return keyed('signup-request-mark-v1', JSON.stringify([r.id, text(r.email), text(r.full_name), ...(viaStrava ? [text(r.notify_email)] : [])])).slice(0, 22);
  } catch {
    return null;
  }
}
