import { NextResponse } from 'next/server';
import { requireAthleteOrPending, requireAthleteOrPendingError } from '@/lib/auth/garmin-connect-gate';
import { reportGarminAuthFailure } from '@/lib/garmin/auth-guard';
import { NATIVE_SCHEME, garminSsoSignInUrl } from '@/lib/data-sources/native';

export const dynamic = 'force-dynamic';

const UPDATE_APP = 'כדי לחבר את Garmin צריך לעדכן את האפליקציה לגרסה החדשה.';

/**
 * GET /api/me/data-sources/garmin/sso?return=garmin — the Garmin page the app opens. Garmin comes back to its
 * own address (lib/data-sources/native GARMIN_RETURN says why) and the app takes the ticket there.
 *
 * An app that does not say `return=garmin` can only take a ticket from OUR address, which Garmin's token
 * service never accepts: it is told to update, instead of a sign-in that is bound to fail. 401 with the
 * sentence in `error`, because that is the one answer those versions show as it is written.
 *
 * Also open to a caller whose own join request is waiting (lib/auth/garmin-connect-gate.ts).
 * 403 { code: 'account_not_active' } = the account, not the session: do not sign out.
 */
export async function GET(request: Request) {
  const auth = await requireAthleteOrPending(request);
  if (!auth.ok) {
    if (auth.status !== 401) reportGarminAuthFailure('connect_refused', auth.status, auth.code ?? auth.error);
    return requireAthleteOrPendingError(auth);
  }
  if (new URL(request.url).searchParams.get('return') !== 'garmin') {
    return NextResponse.json({ error: UPDATE_APP, code: 'update_app' }, { status: 401 });
  }
  return NextResponse.json({
    signInUrl: garminSsoSignInUrl(),
    callbackScheme: NATIVE_SCHEME,
  });
}
