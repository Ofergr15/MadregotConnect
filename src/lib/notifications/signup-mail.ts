import { APPROVER_EMAILS } from '@/lib/constants';
import { isSyntheticAuthEmail } from '@/lib/auth/athlete-identity';
import { errorCode } from '@/lib/errors/swallowed';
import { resolveClubScope } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';
import { createServerClient } from '@/lib/supabase/server';
import { onlyApprovers } from './approvers';
import { recipientsForKind } from './routing';

/**
 * Who is mailed about people waiting to join: the new-request mail and the evening list of who still waits.
 *
 * Switch `signup_mail_follows_routing`, off (the club row alone; not read = off): APPROVER_EMAILS, as always.
 * On: the people the push goes to, `notification_routing` for `signup_request` and then only those who can approve
 * (./approvers). The same rule for an empty answer: no routing, or not readable = APPROVER_EMAILS; routed to nobody = [], no mail.
 * An account that is not active is left out, as push leaves it out, and so is one with no real address. When that leaves
 * nobody, though somebody was routed, APPROVER_EMAILS again: a person who waits must not go unheard. Never throws.
 */
export async function signupMailRecipients(): Promise<string[]> {
  try {
    const db = createServerClient();
    const { rows } = await readClubEnablementRows(['signup_mail_follows_routing'], db);
    if (!rows || !resolveClubScope('signup_mail_follows_routing', rows)) return APPROVER_EMAILS;
    const routed = await recipientsForKind('signup_request', db);
    if (routed === null) return APPROVER_EMAILS;
    if (!routed.length) return [];
    const { data, error } = await db.from('athletes').select('email, status').in('id', await onlyApprovers(db, routed));
    if (error) throw error;
    const to = ((data ?? []) as Array<{ email: string | null; status: string | null }>)
      .filter((p) => p.status === 'active' && !!p.email?.includes('@') && !isSyntheticAuthEmail(p.email))
      .map((p) => p.email!.trim().toLowerCase());
    return to.length ? [...new Set(to)] : APPROVER_EMAILS;
  } catch (err) {
    console.error('[signup-mail] the routed list was not read, the approver list is mailed:', errorCode(err));
    return APPROVER_EMAILS;
  }
}
