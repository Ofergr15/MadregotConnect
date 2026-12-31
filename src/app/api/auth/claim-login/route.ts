import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createSyntheticSession } from '@/lib/auth/synthetic-session';
import { DEVICE_COOKIE, DEVICE_COOKIE_OPTIONS, signDeviceToken } from '@/lib/auth/device-token';
import { HANDOFF_TTL_MS, challengeFor } from '@/lib/auth/login-handoff';
import { isClosedLogin } from '@/lib/auth/closed-row';
import { claimHandoff, isAppGrant, normalizeHandoffCode } from '@/lib/auth/login-handoff-server';
import { PARKED_FRESH_MS, memberAt } from '@/lib/auth/sign-in-record';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/claim-login  { verifier, code? }
 *
 * Collects a Strava login that finished somewhere this browser cannot see — iOS's
 * in-app browser sheet, which a standalone PWA is forced to open for a
 * cross-origin navigation and which has its own storage partition. The callback
 * parked the login in login_handoffs; this hands it to whoever holds the matching
 * verifier, which is only ever the app that started it.
 *
 * 404 is the normal, expected answer: the app polls on every foreground, and most
 * of the time there is nothing waiting. It must not be treated as a failure.
 *
 * A Strava login also needs the code the page at the end of that login showed
 * (lib/auth/login-handoff-server): without it the answer is 409 `code_required`, and a
 * wrong one is 403 `wrong_code` with the tries left. The iPhone app sends the grant its sign-in
 * sheet was handed in the same field (lib/auth/native-login). An install-key row needs no code.
 * 503 means the database did not answer: the login may still be there, so the app asks again.
 */
export async function POST(req: NextRequest) {
  let verifier: unknown;
  let rawCode: unknown;
  try {
    ({ verifier, code: rawCode } = await req.json());
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(verifier)) {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  }
  const code = rawCode == null || rawCode === '' ? null : normalizeHandoffCode(rawCode);
  if (rawCode != null && rawCode !== '' && !code) {
    return NextResponse.json({ error: 'Bad request', code: 'bad_request' }, { status: 400 });
  }

  const challenge = await challengeFor(verifier);

  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

  let result: Awaited<ReturnType<typeof claimHandoff>>;
  try {
    result = await claimHandoff(admin, challenge, code);
  } catch (error) {
    console.error('claim-login: lookup failed', error);
    return NextResponse.json({ error: 'unavailable', code: 'unavailable' }, { status: 503 });
  }
  if (result.kind === 'code_required') {
    return NextResponse.json({ error: 'code_required', code: 'code_required', codeRequired: true, attemptsLeft: result.attemptsLeft }, { status: 409 });
  }
  if (result.kind === 'wrong_code') {
    return NextResponse.json({ error: 'wrong_code', code: 'wrong_code', codeRequired: true, attemptsLeft: result.attemptsLeft }, { status: 403 });
  }
  if (result.kind === 'unavailable') {
    return NextResponse.json({ error: 'unavailable', code: 'unavailable' }, { status: 503 });
  }
  if (result.kind !== 'claimed') {
    return NextResponse.json({ error: 'No pending login' }, { status: 404 });
  }
  const claimed = { auth_email: result.authEmail, created_at: result.createdAt, expires_at: result.expiresAt };

  // Removed since the login was parked (an install key waits up to six hours): nothing to hand over.
  if (await isClosedLogin(admin, claimed.auth_email)) {
    return NextResponse.json({ error: 'No pending login' }, { status: 404 });
  }

  // The iPhone app reads its member's id from the session itself; the website asks for it.
  const athleteId = isAppGrant(code) ? await memberAt(admin, claimed.auth_email).catch(() => null) : null;
  const session = await createSyntheticSession(admin, claimed.auth_email, athleteId ? { athlete_id: athleteId } : {},
    !justFromStrava(claimed) ? { way: 'parked_login', headers: req.headers } : { way: 'strava_parked', headers: req.headers });
  if (session.error || !session.session) {
    // The row is already spent. Deliberate: a verifier that failed here must not
    // be retryable, or a bug in session minting becomes an unlimited retry
    // window on a login that was authorised minutes ago.
    console.error('claim-login: session mint failed', session.error);
    return NextResponse.json({ error: 'Login failed' }, { status: 500 });
  }

  const response = NextResponse.json({
    session: {
      access_token: session.session.access_token,
      refresh_token: session.session.refresh_token,
    },
  });

  // The whole point of the exercise: this cookie lands in the APP's partition,
  // so from here on /api/auth/silent-session can re-mint a session on its own
  // and the member never sees a login screen again.
  const deviceToken = signDeviceToken(claimed.auth_email);
  if (deviceToken) response.cookies.set(DEVICE_COOKIE, deviceToken, DEVICE_COOKIE_OPTIONS);
  return response;
}

/**
 * Parked by a Strava sign-in a moment ago? The other thing that parks a login, the key of an installed icon
 * (api/auth/install-key), lives for hours and is no new sign-in. Both times are the server's own.
 */
function justFromStrava(row: { created_at?: string | null; expires_at?: string | null }): boolean {
  const made = Date.parse(row.created_at ?? '');
  return Date.parse(row.expires_at ?? '') - made <= HANDOFF_TTL_MS + 60_000 && Date.now() - made <= PARKED_FRESH_MS;
}
