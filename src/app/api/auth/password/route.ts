import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
// Off = the very answer of a path that does not exist.
import { GET as noRoute } from '@/app/api/[[...unknown]]/route';
import { clientIp } from '@/lib/academy/intake';
import { DEVICE_COOKIE, readDeviceToken } from '@/lib/auth/device-token';
import { checkPassword } from '@/lib/auth/member-password';
import { accountFirstOn } from '@/lib/auth/one-account';
import { afterAnswer, noSoonerThan } from '@/lib/auth/neutral-answer';
import { PasswordBusy, passwordProblem } from '@/lib/auth/password-hash';
import { resolveFeature } from '@/lib/features/flags';
import { readEnablementRows } from '@/lib/features/server';
import { mailCode } from '@/lib/join-flow/codes';
import { mayAsk } from '@/lib/join-flow/limits';
import { plainAddress } from '@/lib/join-flow/person';
import { normaliseEmail } from '@/lib/signup';
import { createServerClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const answer = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const refuse = (code: string, status: number) => answer({ error: code, code }, status);

/** The signed mark of a browser that signed in as this member before, or null. */
function browserOf(request: Request, email: string): string | null {
  const mark = (request.headers.get('cookie') ?? '').split(/;\s*/).find((c) => c.startsWith(`${DEVICE_COOKIE}=`))?.slice(DEVICE_COOKIE.length + 1);
  return mark && readDeviceToken(mark) === email ? mark : null;
}

/**
 * POST /api/auth/password { email, password } — PUBLIC, flag signin_password. The first half of a sign-in: never a session.
 *   right -> { ok: true }, and a sign-in code is mailed; it is typed at /api/auth/email-code (action 'verify'), as today
 *   401 wrong: a wrong password, no password, an address the club does not know, or the switch is not on for that member
 * 400 invalid_email; 429 too_many (5 in a quarter of an hour from one place, 20 in an hour from anywhere, which does not stop a browser that
 * signed in as this member before; or codes); 503 busy |
 * unavailable. Off for everybody: 404, as a path that does not exist.
 */
export async function POST(request: Request) {
  const startedAt = Date.now();
  try {
    const db = createServerClient() as unknown as SupabaseClient;
    // On for anybody at all = the route is there for everybody: a 404 for some addresses would say who is a member.
    const { rows, failed } = await readEnablementRows(['signin_password'], db);
    if (failed || !rows?.some((r) => r.enabled)) return noRoute();
    const body = (await request.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
    const email = normaliseEmail(typeof body?.email === 'string' ? body.email : '');
    if (!plainAddress(email)) return refuse('invalid_email', 400);
    // Too short or too long can be nobody's password; it says nothing about the address.
    if (passwordProblem(body?.password)) return refuse('wrong', 401);
    const ip = clientIp(request.headers);
    const checked = await checkPassword(db, email, body?.password as string, { ip, browser: browserOf(request, email), waitingToo: await accountFirstOn(db) }, (member) => resolveFeature('signin_password', rows, member).enabled);
    if (checked === 'too-many') return refuse('too_many', 429);
    if (checked === 'right') {
      // The same limits as every other mailed code.
      if (!(await mayAsk(db, email, ip))) return refuse('too_many', 429);
      await afterAnswer(() => mailCode(db, email));
      return answer({ ok: true });
    }
    await noSoonerThan(startedAt);
    return refuse('wrong', 401);
  } catch (err) {
    if (err instanceof PasswordBusy) return refuse('busy', 503);
    console.error('[auth/password] failed', (err as { code?: string } | null)?.code ?? 'failed');
    return refuse('unavailable', 503);
  }
}
