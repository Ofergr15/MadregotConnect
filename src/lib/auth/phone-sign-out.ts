import { requireSession } from '@/lib/auth-session';
import { authUserIdOf, bearerOf } from '@/lib/auth/phone-step';
import { REQUESTS_TABLE } from '@/lib/auth/phone-requests';
import { SIGN_IN_TABLE } from '@/lib/auth/sign-in-erase';
import { createServerClient } from '@/lib/supabase/server';
import { withTimeout } from '@/lib/with-timeout';

const WAIT_MS = 1_500;

/**
 * Signing out on the web signs the account out on every device (auth-js `signOut()` with no scope), so all its sign-ins are
 * marked ended here, approved or not, and their open requests close. Called only while the new-phone step is in use
 * (lib/auth/phone-step). Never throws and never holds the sign-out up: not written = as if it was not called.
 */
export async function endOnSignOut(request: Request): Promise<void> {
  const work = async () => {
    const token = bearerOf(request);
    if (!token || !(await requireSession(request)).ok) return;
    const account = authUserIdOf(token);
    if (!account) return;
    const db = createServerClient();
    const at = new Date().toISOString();
    const { data, error } = await db.from(SIGN_IN_TABLE).update({ ended_at: at }).eq('auth_user_id', account).is('ended_at', null).select('session_id');
    if (error) throw error;
    const ids = ((data ?? []) as Array<{ session_id: string }>).map((s) => s.session_id);
    if (!ids.length) return;
    const closed = await db.from(REQUESTS_TABLE).update({ closed_at: at, result: 'ended' }).in('session_id', ids).is('closed_at', null);
    if (closed.error) throw closed.error;
  };
  try { await withTimeout(work(), WAIT_MS, 'sign-out'); } catch (err) {
    console.warn('[auth/sign-out] the phone was not marked', { code: (err as { code?: string })?.code ?? (err as Error)?.name });
  }
}
