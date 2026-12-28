import { after } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
// Off = the very answer of a path that does not exist.
import { GET as noRoute } from '@/app/api/[[...unknown]]/route';
import { clientIp } from '@/lib/academy/intake';
import { tellSignInChanged } from '@/lib/account/sign-in-changed';
import { answer, passwordFailed, refuse } from '@/lib/auth/password-answers';
import { passwordProblem } from '@/lib/auth/password-hash';
import { takePasswordLink } from '@/lib/auth/password-link';
import { passwordLinkSwitch } from '@/lib/auth/password-link-switch';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/password/link { token, password } — PUBLIC, flags staff_password_reset and signin_password. The page the staff's link
 * leads to: the person chooses a password. { ok: true }, and no session.
 * 400 bad_link (used, over an hour old, or there is none) | too_short | too_long | known_password; 429 too_many; 503 busy | unavailable.
 * Off for everybody: 404, as a path that does not exist.
 */
export async function POST(request: Request) {
  try {
    const db = createServerClient() as unknown as SupabaseClient;
    const mayUse = await passwordLinkSwitch(db);
    if (!mayUse) return noRoute();
    const body = (await request.json().catch(() => null)) as { token?: unknown; password?: unknown } | null;
    const problem = passwordProblem(body?.password);
    if (problem) return refuse(problem, 400);
    const saved = await takePasswordLink(db, body?.token, body?.password as string, clientIp(request.headers), mayUse);
    if (saved === 'too-many') return refuse('too_many', 429);
    if (saved === 'bad-link') return refuse('bad_link', 400);
    after(() => tellSignInChanged(saved, 'password'));
    return answer({ ok: true });
  } catch (err) {
    return passwordFailed('auth/password/link', err);
  }
}
