import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { mintMemberSession } from '@/lib/auth/member-session';
import { DEVICE_COOKIE, DEVICE_COOKIE_OPTIONS, signDeviceToken } from '@/lib/auth/device-token';
import { appleAudiences, verifyAppleIdentityToken } from '@/lib/auth/apple-identity';
import { appleSignInOn, linkAppleToAthlete, matchAppleIdentity } from '@/lib/auth/apple-signin';
import { afterResponse, identityTokenClientId, rememberAppleAuthorization } from '@/lib/auth/apple-tokens';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { clientIp, createRateLimiter } from '@/lib/academy/intake';
import { readCappedJson } from '@/lib/public-sinks';

export const dynamic = 'force-dynamic';

// POST /api/auth/apple — Sign in with Apple for the native app (App Store guideline 4.8).
//
//   { identityToken, nonce }                    -> { ok, session, athleteId, … }  same body as the email code
//                                                  403 { error: 'not-linked' }    no member for this Apple ID
//                                                  403 { error: 'account-closed' } removed / disconnected member
//   { action: 'link', identityToken, nonce }    -> { ok: true, linked: true }   Bearer required: ties the Apple ID
//                                                  to the caller's own row (the only way in for a Hide-My-Email account).
//                                                  Same Apple ID again → 200 (idempotent).
//                                                  409 { error: 'already-linked-self' } caller's row has a DIFFERENT Apple ID
//                                                  409 { error: 'apple-taken' }         this Apple ID is on another account
//                                                  Neither 409 names the other account or echoes a sub / Apple email.
//
// Every form may carry `authorizationCode` (ASAuthorizationAppleIDCredential.authorizationCode, valid 5 minutes,
// one use). It buys the refresh token that lets us revoke Sign in with Apple when the account is deleted
// (lib/auth/apple-tokens). Optional, off without its env, and it never changes an answer: a bad code is logged.
//
// The token is verified against Apple's keys (lib/auth/apple-identity: RS256, iss, aud = APPLE_BUNDLE_ID,
// exp, nonce = sha256(raw nonce)). Any verification failure answers the same 401 'invalid-token'.
// The session is minted by mintMemberSession — the same path as the 6-digit email code.
// Default OFF: the club-wide `apple_signin` switch; off → 404, before anything else is read.

const MAX_BODY_BYTES = 12_288;
/** Per IP: a person taps the button a few times at most; 20/min keeps a retry loop and stops a script. */
const allowFromIp = createRateLimiter(20, 60_000);

const json = (body: unknown, status = 200) => NextResponse.json(body, { status });

export async function POST(request: Request) {
  const supabase = createServerClient();
  if (!(await appleSignInOn(supabase))) return json({ error: 'Not available' }, 404);
  if (!allowFromIp(clientIp(request.headers))) return json({ error: 'too-many' }, 429);

  const audiences = appleAudiences();
  if (audiences.length === 0) return json({ error: 'not-configured' }, 503);

  const read = await readCappedJson(request, MAX_BODY_BYTES);
  if (!read.ok) return json({ error: read.reason === 'too_large' ? 'too-large' : 'bad-body' }, read.reason === 'too_large' ? 413 : 400);
  const body = (read.body && typeof read.body === 'object' ? read.body : {}) as Record<string, unknown>;
  const rawNonce = typeof body.nonce === 'string' ? body.nonce : '';

  try {
    const verified = await verifyAppleIdentityToken(body.identityToken, { audiences, rawNonce });
    if (!verified.ok) {
      if (verified.error === 'jwks-unavailable') return json({ error: 'apple-unavailable' }, 503);
      console.warn('[auth/apple] token refused:', verified.error);
      return json({ error: 'invalid-token' }, 401);
    }
    const claims = verified.claims;
    const authorization = { sub: claims.sub, clientId: identityTokenClientId(body.identityToken, audiences), code: body.authorizationCode };

    if (body.action === 'link') {
      // Only with a verified session: the caller links their OWN row, never one named in the body.
      const { denied, caller } = await resolveVerifiedCaller(request);
      if (denied) return denied;
      if (!caller.athleteId) return json({ error: 'no-athlete' }, 403);
      const linked = await linkAppleToAthlete(supabase, caller.athleteId, claims.sub);
      if (linked.ok) {
        // Awaited, unlike sign-in: the app may link again right before deleting the account, to hand us a
        // token for a member who signed in before we kept them. It must be stored when this answers.
        await rememberAppleAuthorization(supabase, { ...authorization, from: 'account' });
        return json({ ok: true, linked: true });
      }
      const status = linked.error === 'not-ready' ? 503 : linked.error === 'no-athlete' ? 403 : 409;
      return json({ error: linked.error }, status);
    }

    const match = await matchAppleIdentity(supabase, claims);
    if (match.kind === 'not-ready') return json({ error: 'not-ready' }, 503);
    if (match.kind === 'closed') return json({ error: 'account-closed' }, 403);
    if (match.kind === 'not-linked') {
      // Next stop is the join form, which can take longer than the code lives: exchange it now, hold the token.
      if (authorization.code) afterResponse(() => rememberAppleAuthorization(supabase, { ...authorization, from: 'signin' }));
      return json({ error: 'not-linked' }, 403);
    }

    const minted = await mintMemberSession(supabase, match.member);
    if (!minted.ok) {
      console.error('[auth/apple] session mint failed:', minted.error);
      return json({ error: 'failed' }, 500);
    }
    afterResponse(() => rememberAppleAuthorization(supabase, { ...authorization, from: 'account' }));
    const response = NextResponse.json(minted.body);
    const device = signDeviceToken(match.member.email);
    if (device) response.cookies.set(DEVICE_COOKIE, device, DEVICE_COOKIE_OPTIONS);
    return response;
  } catch (err) {
    console.error('[auth/apple] failed:', err);
    return json({ error: 'failed' }, 500);
  }
}
