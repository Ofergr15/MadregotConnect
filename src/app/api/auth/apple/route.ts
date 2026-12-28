import { errorCode, errorWord } from '@/lib/errors/swallowed';
import { NextResponse, after } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { mintMemberSession } from '@/lib/auth/member-session';
import { DEVICE_COOKIE, DEVICE_COOKIE_OPTIONS, signDeviceToken } from '@/lib/auth/device-token';
import { appleAudiences, verifyAppleIdentityToken } from '@/lib/auth/apple-identity';
import { stampSignedIn } from '@/lib/auth/invite-token';
import { appleSwitches, linkAppleToAthlete, matchAppleIdentity } from '@/lib/auth/apple-signin';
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
//                                                  With `join_account_first` it also takes `code`, from
//   { action: 'link-code' }                     -> { ok: true }: a code to the caller's own address. 409 no-address;
//                                                  429 too-many. Without a right code:
//                                                  403 { error: 'needs-code' }
//                                                  Neither 409 names the other account or echoes a sub / Apple email.
//
// The token is verified against Apple's keys (lib/auth/apple-identity: RS256, iss, aud = APPLE_BUNDLE_ID,
// exp, nonce = sha256(raw nonce)). Any verification failure answers the same 401 'invalid-token'.
// The session is minted by mintMemberSession — the same path as the 6-digit email code.
// Default OFF: the club-wide `apple_signin` switch; off → 404, before anything else is read.

const MAX_BODY_BYTES = 12_288;
/** Per address, for everybody behind it together (one Wi-Fi, one mobile carrier): room for 60 people who each try twice. */
const allowFromIp = createRateLimiter(120, 60_000);

const json = (body: unknown, status = 200) => NextResponse.json(body, { status });

export async function POST(request: Request) {
  const supabase = createServerClient();
  const { on, accountFirst } = await appleSwitches(supabase);
  if (!on) return json({ error: 'Not available' }, 404);
  if (!allowFromIp(clientIp(request.headers))) return json({ error: 'too-many' }, 429);

  const audiences = appleAudiences();
  if (audiences.length === 0) return json({ error: 'not-configured' }, 503);

  const read = await readCappedJson(request, MAX_BODY_BYTES);
  if (!read.ok) return json({ error: read.reason === 'too_large' ? 'too-large' : 'bad-body' }, read.reason === 'too_large' ? 413 : 400);
  const body = (read.body && typeof read.body === 'object' ? read.body : {}) as Record<string, unknown>;
  const rawNonce = typeof body.nonce === 'string' ? body.nonce : '';

  try {
    if (body.action === 'link-code' && accountFirst) {
      const { denied, caller } = await resolveVerifiedCaller(request);
      if (denied) return denied;
      if (!caller.athleteId || caller.viewingAsBy) return json({ error: 'no-athlete' }, 403);
      const { sendConnectCode } = await import('@/lib/auth/connect-code');
      const sent = await sendConnectCode(supabase as never, caller.athleteId, (work) => after(work));
      return sent === 'sent' ? json({ ok: true }) : json({ error: sent }, sent === 'too-many' ? 429 : 409);
    }
    const verified = await verifyAppleIdentityToken(body.identityToken, { audiences, rawNonce });
    if (!verified.ok) {
      if (verified.error === 'jwks-unavailable') return json({ error: 'apple-unavailable' }, 503);
      console.warn('[auth/apple] token refused:', verified.error);
      return json({ error: 'invalid-token' }, 401);
    }
    const claims = verified.claims;

    if (body.action === 'link') {
      // Only with a verified session: the caller links their OWN row, never one named in the body.
      const { denied, caller } = await resolveVerifiedCaller(request);
      if (denied) return denied;
      if (!caller.athleteId) return json({ error: 'no-athlete' }, 403);
      const connect = accountFirst ? await import('@/lib/auth/connect-code') : null;
      if (connect && (caller.viewingAsBy || !(await connect.useConnectCode(supabase as never, caller.athleteId, body.code)))) return json({ error: 'needs-code' }, 403);
      const linked = await linkAppleToAthlete(supabase, caller.athleteId, claims.sub);
      if (linked.ok && connect) after(() => connect.tellConnected(supabase as never, caller.athleteId as string));
      if (linked.ok) return json({ ok: true, linked: true });
      const status = linked.error === 'not-ready' ? 503 : linked.error === 'no-athlete' ? 403 : 409;
      return json({ error: linked.error }, status);
    }

    const match = await matchAppleIdentity(supabase, claims, accountFirst);
    if (match.kind === 'not-ready') return json({ error: 'not-ready' }, 503);
    if (match.kind === 'closed') return json({ error: 'account-closed' }, 403);
    if (match.kind === 'not-linked') return json({ error: 'not-linked' }, 403);

    const minted = await mintMemberSession(supabase, match.member, { way: 'apple', headers: request.headers });
    if (!minted.ok) {
      console.error('[auth/apple] session mint failed:', errorWord(minted.error));
      return json({ error: 'failed' }, 500);
    }
    await stampSignedIn(supabase, match.member.id);
    const response = NextResponse.json(minted.body);
    const device = signDeviceToken(match.member.email);
    if (device) response.cookies.set(DEVICE_COOKIE, device, DEVICE_COOKIE_OPTIONS);
    return response;
  } catch (err) {
    console.error('[auth/apple] failed:', errorCode(err));
    return json({ error: 'failed' }, 500);
  }
}
