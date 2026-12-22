import { NextResponse } from 'next/server';
import { requireAthleteOrPending, requireAthleteOrPendingError } from '@/lib/auth/garmin-connect-gate';
import { APP_URL } from '@/lib/constants';
import { reportGarminAuthFailure } from '@/lib/garmin/auth-guard';
import { NATIVE_SCHEME, garminNativeServiceUrl, garminSsoSignInUrl } from '@/lib/data-sources/native';

export const dynamic = 'force-dynamic';

/**
 * GET /api/me/data-sources/garmin/sso — where the app's ASWebAuthenticationSession
 * opens. The service URL is fixed by the server (APP_URL) so the ticket exchange
 * below uses exactly the same string; the client never chooses it.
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
  return NextResponse.json({
    signInUrl: garminSsoSignInUrl(garminNativeServiceUrl(APP_URL)),
    callbackScheme: NATIVE_SCHEME,
  });
}
