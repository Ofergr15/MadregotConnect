import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireAthlete } from '@/lib/auth-session';
import { garminFinishLaterError, garminLogin, garminResumeMfa, garminVerifyMfa, GARMIN_RATE_LIMITED_ERROR } from '@/lib/garmin/auth-mfa';
import { loadDataSourcesStatus, storeGarminTokens } from '@/lib/data-sources/server';
import { afterGarminConnect } from '@/lib/data-sources/after-connect';
import { isLimit, noteGarminConnectedInApp, noteGarminTryFailed, tryAnswer } from '@/lib/garmin/connect-tries';

// The workouts that waited go to the watch here, next week's after the answer (lib/watch/after-connect.ts).
export const maxDuration = 300;

export const dynamic = 'force-dynamic';

/**
 * POST /api/me/data-sources/garmin/password — the fallback when Garmin's own page
 * won't open. Self-only (JWT).
 *
 *   { email, password }            → { ok, status, watchResent } | { mfaRequired, sessionId }
 *   { email, sessionId, mfaCode }  → { ok, status, watchResent }
 *   { email, resumeSessionId }     → the same; the tap after a rate-limited exchange, no code (Q-191)
 *
 * The password is sent to Garmin once and dropped; only the resulting tokens are
 * stored, encrypted, by this route — the blob is never returned. Nothing from the
 * body is ever logged.
 */
export async function POST(request: Request) {
  const auth = await requireAthlete(request);
  if (!auth.ok) return authError(auth);
  const body = await request.json().catch(() => ({}));
  const email = typeof body?.email === 'string' ? body.email.trim() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : '';
  const mfaCode = typeof body?.mfaCode === 'string' ? body.mfaCode.trim() : '';
  const resumeSessionId = typeof body?.resumeSessionId === 'string' ? body.resumeSessionId : '';

  try {
    let tokens: unknown;
    if (resumeSessionId || (sessionId && mfaCode)) {
      const r = resumeSessionId ? await garminResumeMfa(resumeSessionId) : await garminVerifyMfa(sessionId, mfaCode);
      if ('error' in r) {
        if (r.why) await noteGarminTryFailed(auth.user.athleteId, 'app', r.why);
        return NextResponse.json(
          { error: r.resumeUntil ? garminFinishLaterError(r.resumeUntil, body?.timeZone) : r.error, ...tryAnswer(r.why), ...(r.resumeSessionId ? { resumeSessionId: r.resumeSessionId } : {}), ...(r.resumeUntil ? { resumeUntil: new Date(r.resumeUntil).toISOString() } : {}) },
          { status: isLimit(r.why) || r.error === GARMIN_RATE_LIMITED_ERROR ? 429 : 401 },
        );
      }
      tokens = r.tokens;
    } else {
      if (!email || !password) return NextResponse.json({ error: 'יש להזין אימייל וסיסמה' }, { status: 400 });
      const r = await garminLogin(email, password);
      if ('error' in r) {
        if (r.why) await noteGarminTryFailed(auth.user.athleteId, 'app', r.why);
        return NextResponse.json({ error: r.error, ...tryAnswer(r.why) }, { status: r.error.includes('locked') || isLimit(r.why) || r.error === GARMIN_RATE_LIMITED_ERROR ? 429 : 401 });
      }
      if ('mfaRequired' in r) return NextResponse.json({ mfaRequired: true, sessionId: r.sessionId });
      tokens = r.tokens;
    }
    const db = createServerClient();
    const saved = await storeGarminTokens(db, auth.user.athleteId, tokens, email, 'password', body?.timeZone).catch(async (e: unknown) => {
      await noteGarminTryFailed(auth.user.athleteId, 'app', { code: 'save_failed', askedGarmin: true });
      throw e;
    });
    // Removed while signing in to Garmin: the refusal requireAthlete gives at the start.
    if (saved === 'removed') return authError({ status: 403, error: 'Account is not active' });
    await noteGarminConnectedInApp(auth.user.athleteId);
    const { watchResent } = await afterGarminConnect(auth.user.athleteId, body?.timeZone);
    return NextResponse.json({ ok: true, status: await loadDataSourcesStatus(db, auth.user.athleteId, { done: true }), watchResent });
  } catch (error: any) {
    // Status code only: axios errors carry the request config, which holds the body.
    console.error('garmin native password: failed', error?.response?.status ?? error?.code);
    return NextResponse.json({ error: 'ההתחברות נכשלה. נסו שוב.' }, { status: 500 });
  }
}
