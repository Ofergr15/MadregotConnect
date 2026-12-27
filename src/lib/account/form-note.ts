import type { SupabaseClient } from '@supabase/supabase-js';
import { switchedOn } from '@/lib/auth/sign-in-record';
import { withTimeout } from '@/lib/with-timeout';

/**
 * What a member reads after their account was deleted (`self_delete_form_note`). The same for everybody, whatever was found, kept,
 * erased or not looked for: a line that came only sometimes would say whether there is a form. The website says it to
 * whoever sent a request to delete (`profile.deleteFormNote`).
 */
export const FORM_NOTE = {
  he: 'אם מולא בנפרד טופס הרשמה, אולי הוא נשאר במועדון. אפשר לבקש מהצוות להסיר אותו.',
  en: 'If a sign-up form was filled in separately, it may have stayed with the club. The staff can be asked to remove it.',
} as const;

/** Asked before the deletion, while the member is known. Off, or not known: no line. Never throws. */
export async function formNote(db: SupabaseClient, athleteId: string): Promise<{ formNote?: typeof FORM_NOTE }> {
  try {
    const { on } = await withTimeout(switchedOn('self_delete_form_note', db, async () => athleteId), 1_000, 'form note');
    return on ? { formNote: FORM_NOTE } : {};
  } catch { return {}; }
}
