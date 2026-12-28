import { after } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
// Off = the very answer of a path that does not exist.
import { GET as noRoute } from '@/app/api/[[...unknown]]/route';
import { clientIp } from '@/lib/academy/intake';
import { tellSignInChanged } from '@/lib/account/sign-in-changed';
import { mailForgotCode, saveForgotten, type MayUse } from '@/lib/auth/member-password';
import { afterAnswer, noSoonerThan } from '@/lib/auth/neutral-answer';
import { answer, passwordFailed, refuse } from '@/lib/auth/password-answers';
import { passwordProblem } from '@/lib/auth/password-hash';
import { resolveFeature } from '@/lib/features/flags';
import { readEnablementRows } from '@/lib/features/server';
import { mayAsk } from '@/lib/join-flow/limits';
import { plainAddress } from '@/lib/join-flow/person';
import { normaliseEmail } from '@/lib/signup';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/password/forgot — PUBLIC, flag signin_password. A new password by a code from the member's own mailbox.
 *   { action: 'send', email }                  -> { ok: true }, whoever the address belongs to, before anybody is looked up
 *   { action: 'save', email, password, code }  -> { ok: true }. No session: they sign in with it, and get the sign-in code
 * 400 invalid_email | too_short | too_long | known_password | wrong_code (also an expired one, and an address the club does not know) |
 * bad_request; 429 too_many; 503 busy | unavailable. Ends no session. Off for everybody: 404, as a path that does not exist.
 */
export async function POST(request: Request) {
  const startedAt = Date.now();
  try {
    const db = createServerClient() as unknown as SupabaseClient;
    const { rows, failed } = await readEnablementRows(['signin_password'], db);
    if (failed || !rows?.some((r) => r.enabled)) return noRoute();
    const mayUse: MayUse = (member) => resolveFeature('signin_password', rows, member).enabled;
    const body = (await request.json().catch(() => null)) as { action?: unknown; email?: unknown; password?: unknown; code?: unknown } | null;
    if (body?.action !== 'send' && body?.action !== 'save') return refuse('bad_request', 400);
    const email = normaliseEmail(typeof body.email === 'string' ? body.email : '');
    if (!plainAddress(email)) return refuse('invalid_email', 400);
    const ip = clientIp(request.headers);
    if (body.action === 'send') {
      // The same limits as every other mailed code; they know nothing about who the address is.
      if (!(await mayAsk(db, email, ip))) return refuse('too_many', 429);
      await afterAnswer(() => mailForgotCode(db, email, ip, mayUse));
      return answer({ ok: true });
    }
    const problem = passwordProblem(body.password);
    if (problem) return refuse(problem, 400);
    const saved = await saveForgotten(db, email, body.password as string, body.code, ip, mayUse);
    if (saved === 'too-many') return refuse('too_many', 429);
    if (saved === 'wrong') {
      await noSoonerThan(startedAt);
      return refuse('wrong_code', 400);
    }
    after(() => tellSignInChanged(saved, 'password'));
    return answer({ ok: true });
  } catch (err) {
    return passwordFailed('auth/password/forgot', err);
  }
}
