import type { SupabaseClient } from '@supabase/supabase-js';

export interface MailPerson { name?: string | null; gender?: 'male' | 'female' | null }

/**
 * Who a mail speaks to: the name, and the gender somebody wrote about themselves (copied onto the account when they are approved).
 * The mails say "ברוך הבא" or "ברוכה הבאה" by it, and with none a greeting that fits both (Ofer, 2027-01-01). Never throws: no mail waits for it.
 */
export async function mailPerson(db: SupabaseClient, athleteId: string | null | undefined, signupRequestId?: string | null): Promise<MailPerson> {
  const out: MailPerson = {};
  const sex = (g: unknown) => (g === 'male' || g === 'female' ? g : null);
  try {
    if (athleteId) {
      const { data } = await db.from('athletes').select('name, gender').eq('id', athleteId).maybeSingle();
      const row = data as { name?: string | null; gender?: string | null } | null;
      out.name = row?.name ?? null;
      out.gender = sex(row?.gender);
    }
    if (signupRequestId && !out.name) {
      const { data } = await db.from('signup_requests').select('full_name').eq('id', signupRequestId).maybeSingle();
      out.name = (data as { full_name?: string | null } | null)?.full_name ?? null;
    }
  } catch { /* greeted without it */ }
  return out;
}
