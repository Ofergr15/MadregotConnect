import type { createServerClient } from '@/lib/supabase/server';
import { SUPER_USER_EMAIL } from '@/lib/constants';
import { hasRole } from '@/lib/auth/roles';
import { notifyAdminNewU21Request } from '@/lib/email';
import { notifyStaff, staffRecipientIds } from '@/lib/notifications/staff';
import { u21RequestCopy } from '@/lib/notifications/copy';
import { contactErrorCode } from './contact-server';

/** Whoever may open the list: admins and the owner. Not read = nobody more than that; the request waits in the list all the same. */
async function adminsOf(db: ReturnType<typeof createServerClient>, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const { data, error } = await db.from('athletes').select('id, email, role, extra_roles').in('id', ids);
  if (error) throw error;
  return ((data ?? []) as Array<{ id: string; email: string | null; role: string | null; extra_roles: string[] | null }>)
    .filter((a) => hasRole({ role: a.role, roles: a.extra_roles }, 'admin') || a.email?.toLowerCase() === SUPER_USER_EMAIL).map((a) => a.id);
}

/**
 * A new U21 request reaches staff like any request (owner, 1.1.2027): a notification and a mail. Many of them are minors, so neither says
 * who it is: the name and the phones are read in the list alone. Never throws: the request is saved already.
 */
export async function tellStaffOfU21Request(db: ReturnType<typeof createServerClient>): Promise<void> {
  await Promise.all([
    (async () => notifyStaff({
      kind: 'signup_request',
      url: '/dashboard/u21-contact',
      tag: `u21-request-${crypto.randomUUID()}`,
      category: 'management',
      extraRecipientIds: await staffRecipientIds(),
      narrow: (ids) => adminsOf(db, ids),
      copy: u21RequestCopy,
    }))().catch((e: unknown) => console.error('[u21/contact] the notification did not go:', contactErrorCode(e))),
    (async () => notifyAdminNewU21Request())().catch((e: unknown) => console.error('[u21/contact] the mail did not go:', contactErrorCode(e))),
  ]);
}
