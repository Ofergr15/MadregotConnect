import { NextResponse } from 'next/server';
import { supabaseBase } from '@/lib/native/supabase-proxy';
import { rateLimited, SHARED_ADDRESS_LIMIT } from '@/lib/onboarding/signup-status';
import { createServerClient } from '@/lib/supabase/server';
import { isClosedLogin } from '@/lib/auth/closed-row';
import { endedLine } from '@/lib/auth/ended-line';
import { withTimeout } from '@/lib/with-timeout';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * The only way out of this route: one `console.info` line per request, with the numeric
 * status and nothing else (no token, email, id or body), so a failed refresh can be traced.
 */
const json = (body: unknown, status: number, extra: Record<string, string> = {}) => {
  console.info('[native/auth/refresh]', status);
  return NextResponse.json(body, { status, headers: { ...NO_STORE, ...extra } });
};

/** By now the old token is spent, and the app gives up at 10 s: a slow answer here would sign it out. */
const CLOSED_CHECK_MS = 2_000;

/**
 * Never throws, never longer than CLOSED_CHECK_MS: with no database to ask, the refresh goes through
 * as it always did, and the next request refuses a removed member anyway (requireSession).
 */
async function closed(email: string | undefined): Promise<boolean> {
  try { return await withTimeout(isClosedLogin(createServerClient(), email), CLOSED_CHECK_MS, 'closed-row check'); } catch { return false; }
}

/** A sign-in that was ended on purpose is not renewed (lib/auth/phone-step). Asked only while that step is in use. */
async function ended(accessToken: unknown): Promise<boolean> {
  if (process.env.STAFF_PHONE_STEP !== 'on') return false;
  try {
    const { signInEnded } = await import('@/lib/auth/phone-step');
    return await withTimeout(signInEnded(createServerClient(), accessToken), CLOSED_CHECK_MS, 'ended check');
  } catch { return false; }
}

/**
 * POST /api/native/auth/refresh {refresh_token}
 *
 * Public by necessity (an expired access token is why the caller is here). It only
 * forwards a refresh token the caller already holds to the CONFIGURED Supabase project's
 * GoTrue refresh grant and relays the answer — it grants nothing the caller could not get
 * from Supabase directly with the public anon key. A removed member gets no new session here: 401,
 * which the app treats as a spent token (sign in again, where they are told why). Never logs the body or the tokens.
 */
export async function POST(request: Request) {
  const client = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  // Members at one training share one address, and every phone renews: the limit is for all of them together.
  if (rateLimited(`native-refresh:${client}`, Date.now(), SHARED_ADDRESS_LIMIT)) {
    return json({ error: 'too-many' }, 429, { 'Retry-After': '60' });
  }

  const body = (await request.json().catch(() => null)) as { refresh_token?: unknown } | null;
  const refreshToken = typeof body?.refresh_token === 'string' ? body.refresh_token.trim() : '';
  if (!refreshToken) return json({ error: 'invalid_request', error_description: 'refresh_token required' }, 400);

  const base = supabaseBase();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!base || !anonKey) return json({ error: 'not-configured' }, 503);

  let upstream: Response;
  try {
    upstream = await fetch(`${base}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: anonKey },
      body: JSON.stringify({ refresh_token: refreshToken }),
      cache: 'no-store',
    });
  } catch {
    console.error('[native/auth/refresh] upstream unreachable');
    return json({ error: 'upstream-unavailable' }, 502);
  }

  const data = (await upstream.json().catch(() => null)) as Record<string, unknown> | null;
  // The gateway in front of the sign-in server refused our own key (`{message, hint}`): nothing about this person's
  // token, and relayed as a 401 it would sign out every phone that renews. A refusal of the token always says so itself.
  if (upstream.status === 401 && !data?.error && !data?.error_code && !data?.msg) {
    console.error('[native/auth/refresh] gateway refused the server key');
    return json({ error: 'upstream-unavailable' }, 502);
  }
  if (!upstream.ok) {
    // Relay GoTrue's error shape and status (400/401 = spent/revoked/unknown token).
    const err = data ? { error: data.error ?? data.error_code ?? 'refresh-failed', error_description: data.error_description ?? data.msg } : { error: 'refresh-failed' };
    if (upstream.status >= 500) console.error('[native/auth/refresh] upstream status', upstream.status);
    return json(err, upstream.status);
  }
  if (!data) return json({ error: 'bad-upstream-response' }, 502);

  const { access_token, refresh_token, expires_in, expires_at, token_type, user } = data;
  const email = (user as { email?: string } | null | undefined)?.email;
  if (await closed(email)) {
    return json({ error: 'account_inactive', error_description: 'Account is not active', ...(await endedLine(createServerClient, { email })) }, 401);
  }
  if (await ended(access_token)) return json({ error: 'session_ended', error_description: 'This sign-in was ended' }, 401);
  return json({ access_token, refresh_token, expires_in, expires_at, token_type, user }, 200);
}
