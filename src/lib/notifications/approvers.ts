import type { createServerClient } from '@/lib/supabase/server';
import { canApprove } from '@/lib/constants';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { noteSwallowed } from '@/lib/errors/swallowed';

type Db = ReturnType<typeof createServerClient>;

/**
 * Of these people, the ones who can really approve somebody. "Somebody is waiting" was sent to every
 * admin, but approving asks for `canApprove` (lib/auth-session: the row's `is_approver`, or its address
 * on the approver list), and an admin without it was called to a door they cannot open.
 *
 * It only ever takes people OFF the list. When that would leave nobody, or it cannot be read, the list
 * comes back as it was: an alert to the wrong person is better than a person nobody hears about.
 * An empty list stays empty: "routed to nobody" is a choice made on the routing screen.
 */
export async function onlyApprovers(db: Db, ids: string[]): Promise<string[]> {
  if (!ids.length) return ids;
  type Row = { id: string; email?: string | null; status?: string | null; is_approver?: boolean | null };
  try {
    let { data, error } = await db.from('athletes').select('id, email, status, is_approver').in('id', ids) as { data: Row[] | null; error: unknown };
    // Before migration 084: the address list alone.
    if (isMissingColumn(error, 'is_approver')) ({ data, error } = await db.from('athletes').select('id, email, status').in('id', ids) as { data: Row[] | null; error: unknown });
    if (error || !Array.isArray(data)) {
      noteSwallowed('notifications.approvers', error ?? 'no rows');
      return ids;
    }
    // Only an active account: push drops every other one (push.ts computeSilencedAthleteIds), so an
    // approver whose account is not active must not be the reason nobody else's phone rings.
    const may = new Set(data.filter((r) => r.status === 'active' && (r.is_approver === true || canApprove(r.email))).map((r) => r.id));
    const kept = ids.filter((id) => may.has(id));
    return kept.length ? kept : ids;
  } catch (err) {
    noteSwallowed('notifications.approvers', err);
    return ids;
  }
}
