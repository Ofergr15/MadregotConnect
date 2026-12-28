import { after } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
// Off = the very answer of a path that does not exist.
import { GET as noRoute } from '@/app/api/[[...unknown]]/route';
import { tellSignInChanged } from '@/lib/account/sign-in-changed';
import { answer, passwordFailed, refuse } from '@/lib/auth/password-answers';
import { makePasswordLink, type LinkStop } from '@/lib/auth/password-link';
import { passwordLinkSwitch } from '@/lib/auth/password-link-switch';
import { hasRole } from '@/lib/auth/roles';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { notifyPasswordLink } from '@/lib/email';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const STATUS: Record<LinkStop, number> = {
  no_page: 503, not_found: 404, not_yourself: 409, more_rights: 403, not_available: 403, no_address: 409, address_new: 409, too_many: 429,
};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * POST /api/admin/people/password-reset { athleteId } — an admin, as themselves, mails a member a one-time link for choosing a password
 * (lib/auth/password-link). Flags staff_password_reset and signin_password. { ok: true, sent: boolean }; never the link or the address.
 * 403 admin_required | more_rights | not_available; 404 not_found; 409 not_yourself | no_address | address_new (changed in the last
 * seven days); 429 too_many (three a day for one member); 503 no_page | unavailable. Off: 404, as a path that does not exist.
 */
export async function POST(request: Request) {
  try {
    const db = createServerClient() as unknown as SupabaseClient;
    const mayUse = await passwordLinkSwitch(db);
    if (!mayUse) return noRoute();
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    if (!caller.athleteId || caller.viewingAsBy || !(caller.isSuperUser || hasRole(caller, 'admin'))) return refuse('admin_required', 403);
    const body = (await request.json().catch(() => null)) as { athleteId?: unknown } | null;
    if (typeof body?.athleteId !== 'string' || !UUID.test(body.athleteId)) return refuse('bad_request', 400);
    const made = await makePasswordLink(db, { athleteId: caller.athleteId }, body.athleteId, mayUse);
    if (typeof made === 'string') return refuse(made, STATUS[made]);
    console.info('[password-reset] link made', { id: made.id, by: caller.athleteId, for: made.to.athleteId });
    const mail = await notifyPasswordLink({ ...made.to, link: made.link });
    after(() => tellSignInChanged(made.to, 'link'));
    return answer({ ok: true, sent: mail.ok });
  } catch (err) {
    return passwordFailed('admin/people/password-reset', err);
  }
}
