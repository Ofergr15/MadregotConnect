import type { SupabaseClient } from '@supabase/supabase-js';
import { readJoiner } from '@/lib/join-flow/joiner';
import { errorCode } from '@/lib/errors/swallowed';

/** The gender somebody picked when they signed up on the website, onto their account, only while it has none. Never throws: an approval never fails for it. */
export async function copySignupGender(db: SupabaseClient, requestId: string, athleteId: string | undefined): Promise<void> {
  if (!athleteId) return;
  try {
    const { data, error } = await db.from('signup_requests').select('intake').eq('id', requestId).maybeSingle();
    if (error) throw error;
    const gender = readJoiner((data as { intake?: unknown } | null)?.intake)?.gender;
    if (!gender) return;
    const { error: writeError } = await db.from('athletes').update({ gender }).eq('id', athleteId).is('gender', null);
    if (writeError) throw writeError;
  } catch (err) {
    console.error('registration approve: the gender was not copied:', errorCode(err));
  }
}
