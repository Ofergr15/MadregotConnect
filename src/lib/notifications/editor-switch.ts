import type { createServerClient } from '@/lib/supabase/server';
import { SUPER_USER_EMAIL, isStaffRole } from '@/lib/constants';
import { holdsStaffRole, heldRoles } from '@/lib/auth/roles';
import { DRAFTABLE, levelsFor, readGrants } from '@/lib/access/grants';
import { qualitySessionRecipientIds } from '@/lib/quality-session/access';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { noteSwallowed } from '@/lib/errors/swallowed';

type Db = ReturnType<typeof createServerClient>;

/**
 * B27: is `athleteId` sent pushes under `management` without being staff by their main role? Then the app draws that switch
 * for them too. The senders' own lists, so the switch is where the pushes are:
 *  - the quality morning and its photo folder: qualitySessionRecipientIds (super users, the "אינסטגרם" list);
 *  - the answer about a draft: a content grant that files drafts (lib/access/publish-gate, level 2), of any kind;
 *  - everything a coach or a manager is told, to whoever holds such a role beside their main one.
 * undefined = no, or not read: the key is then left out of the answer and no switch is drawn.
 */
export async function editorSwitchFor(supabase: Db, athleteId: string, role: string | null | undefined): Promise<true | undefined> {
  if (isStaffRole(role)) return undefined;   // the staff's own row
  try {
    const [recipients, grants, extra] = await Promise.all([
      qualitySessionRecipientIds(supabase, SUPER_USER_EMAIL),
      readGrants(supabase),
      // Apart from the prefs read: a database without 127 has no such column.
      supabase.from('athletes').select('extra_roles').eq('id', athleteId).maybeSingle(),
    ]);
    if (extra.error && !isMissingColumn(extra.error)) noteSwallowed('notification-prefs.editor-switch', extra.error);
    if (recipients.includes(athleteId)) return true;
    // As publishGate asks: role 'runner', so only the grant counts.
    const levels = levelsFor({ role: 'runner' }, grants[athleteId]);
    if (DRAFTABLE.some((k) => levels[k] === 2)) return true;
    const held = heldRoles(role, (extra.data as { extra_roles?: unknown } | null)?.extra_roles);
    return holdsStaffRole(held) || undefined;
  } catch (err) {
    noteSwallowed('notification-prefs.editor-switch', err);
    return undefined;
  }
}
