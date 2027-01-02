import { NextRequest, NextResponse } from 'next/server';
import { garminFinishLaterError, garminLogin, garminResumeMfa, garminVerifyMfa, GARMIN_RATE_LIMITED_ERROR, garminHeldError } from '@/lib/garmin/auth-mfa';
import { createServerClient } from '@/lib/supabase/server';
import { resolveGarminTarget, storeGarminAuth } from '@/lib/garmin/store-auth';
import { isLimit, noteGarminTryFailed, tryAnswer, type TryFailure } from '@/lib/garmin/connect-tries';
import { endSiteHold, siteHoldUntil, startSiteHold } from '@/lib/garmin/site-hold';

// The workouts that waited go to the watch here, next week's after the answer (lib/watch/after-connect.ts).
export const maxDuration = 300;

export const dynamic = 'force-dynamic';

/**
 * Garmin email/password (+ MFA) → credential stored on the caller's row.
 *
 * Answers with a status only: `{ connected: true, watchResent }`,
 * `{ mfaRequired: true, sessionId }`, or `{ error }`; a 429 of Garmin's or of our brake adds
 * `code: 'garmin_busy'` and `askedGarmin` (lib/garmin/connect-tries), and `resumeUntil` (ISO) when the
 * kept sign-in can still be finished with no new code. `retryAt` (ISO): Garmin refused somebody a moment ago, so this new
 * sign-in was not started and no code was sent (lib/garmin/site-hold). The encrypted credential
 * never leaves the server (lib/garmin/store-auth.ts says who may connect which
 * row). The target is resolved BEFORE Garmin is called, so an unauthorised
 * caller can't use this route as a Garmin password oracle either.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const { email, password, mfaCode, sessionId } = body ?? {};
    const resumeSessionId = typeof body?.resumeSessionId === 'string' ? body.resumeSessionId : '';

    const supabase = createServerClient();
    const resolved = await resolveGarminTarget(req, supabase, body ?? {});
    if ('denied' in resolved) return resolved.denied;

    const { athleteId } = resolved.target;
    const failed = async (why: TryFailure | undefined) => {
      if (why?.code === 'rate_limited' && why.askedGarmin) await startSiteHold(supabase);
      if (why) await noteGarminTryFailed(athleteId, 'website', why);
    };
    let tokens: Record<string, unknown>;
    if (resumeSessionId || (mfaCode && sessionId)) {
      // Q-191: a resume tap carries no code — only the sealed ticket is exchanged.
      const result = resumeSessionId ? await garminResumeMfa(resumeSessionId) : await garminVerifyMfa(sessionId, mfaCode);
      if ('error' in result) {
        // resumeSessionId: the client keeps the MFA form open and sends this on the next tap,
        // so a rate-limited exchange retries without a new code (encrypted, 15-min window).
        const rateLimited = isLimit(result.why) || result.error === GARMIN_RATE_LIMITED_ERROR;
        await failed(result.why);
        return NextResponse.json(
          { error: result.resumeUntil ? garminFinishLaterError(result.resumeUntil, body?.timeZone) : result.error, ...tryAnswer(result.why), ...(result.resumeSessionId ? { resumeSessionId: result.resumeSessionId } : {}), ...(result.resumeUntil ? { resumeUntil: new Date(result.resumeUntil).toISOString() } : {}) },
          { status: rateLimited ? 429 : 401 },
        );
      }
      tokens = result.tokens as unknown as Record<string, unknown>;
    } else {
      if (!email || !password) {
        return NextResponse.json({ error: 'יש להזין אימייל וסיסמה' }, { status: 400 });
      }
      // Only a new sign-in waits: whoever has a code in hand finishes above.
      const held = await siteHoldUntil(supabase);
      if (held) {
        await failed({ code: 'rate_limited', askedGarmin: false });
        return NextResponse.json({ error: garminHeldError(held, body?.timeZone), code: 'garmin_busy', askedGarmin: false, retryAt: new Date(held).toISOString() }, { status: 429 });
      }
      const result = await garminLogin(email, password);
      if ('error' in result) {
        const status = result.error.includes('locked') || isLimit(result.why) || result.error === GARMIN_RATE_LIMITED_ERROR ? 429 : 401;
        await failed(result.why);
        return NextResponse.json({ error: result.error, ...tryAnswer(result.why) }, { status });
      }
      if ('mfaRequired' in result) {
        return NextResponse.json({ mfaRequired: true, sessionId: result.sessionId });
      }
      tokens = result.tokens as unknown as Record<string, unknown>;
    }

    await endSiteHold(supabase);
    const saved = await storeGarminAuth(req, supabase, resolved.target, { email: email || 'garmin-login', tokens }, body?.timeZone);
    if (!saved.ok && !saved.denied) await noteGarminTryFailed(athleteId, 'website', { code: 'save_failed', askedGarmin: true });
    if (!saved.ok) return saved.denied ?? NextResponse.json({ error: 'Failed to save connection' }, { status: 500 });
    return NextResponse.json({ connected: true, watchResent: saved.watchResent });
  } catch (error: any) {
    // Status only — never the error object: axios errors carry the request
    // config, i.e. the password / ticket that was being exchanged.
    console.error('Garmin auth error:', error?.name, error?.response?.status);
    return NextResponse.json({ error: 'ההתחברות נכשלה. נסו שוב.' }, { status: 500 });
  }
}
