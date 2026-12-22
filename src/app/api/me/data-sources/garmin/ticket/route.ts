import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireAthleteOrPending, requireAthleteOrPendingError } from '@/lib/auth/garmin-connect-gate';
import { APP_URL } from '@/lib/constants';
import { exchangeTicketForTokens } from '@/lib/garmin/auth-mfa';
import { BRAKE_MS, errorStatus, reportGarminAuthFailure } from '@/lib/garmin/auth-guard';
import { garminNativeServiceUrl, isPlausibleGarminTicket } from '@/lib/data-sources/native';
import { loadDataSourcesStatus, storeGarminTokens } from '@/lib/data-sources/server';
import { afterGarminConnect } from '@/lib/data-sources/after-connect';

export const dynamic = 'force-dynamic';

/**
 * POST /api/me/data-sources/garmin/ticket  { ticket }
 *
 * Exchanges a Garmin SSO ticket and writes `athletes.garmin_auth` server-side.
 * Self-only (JWT), a caller whose own join request is waiting included
 * (lib/auth/garmin-connect-gate.ts; 403 code 'account_not_active' otherwise). Unlike /api/garmin/ticket-auth, the encrypted blob is NOT
 * returned — the response is the same status GET serves.
 *
 * SSO tickets are bound to the service they were issued for, so the exchange is
 * tried with the app's service URL first; `sso/embed` second, in case Garmin's
 * OAuth preauthorize only honours its own login URL. Which one worked is the
 * spike's open question — logged by kind, never with the ticket.
 *
 * A failure says which one it was, so the app can: 401 `garmin_rejected` (Garmin refused the
 * ticket), 429 `garmin_busy` (Garmin limits us, wait), 502 `garmin_unreachable` (no answer),
 * 500 `save_failed` (ours). Each is in Sentry too (lib/garmin/auth-guard).
 */
export async function POST(request: Request) {
  const auth = await requireAthleteOrPending(request);
  if (!auth.ok) return requireAthleteOrPendingError(auth);
  const body = await request.json().catch(() => ({}));
  const ticket = body?.ticket;
  if (!isPlausibleGarminTicket(ticket)) {
    return NextResponse.json({ error: 'invalid ticket' }, { status: 400 });
  }

  let tokens: unknown;
  try {
    tokens = await exchangeTicketForTokens(ticket, garminNativeServiceUrl(APP_URL));
    console.info('garmin native sso: exchanged', { loginUrl: 'service' });
  } catch (first: any) {
    // Garmin is limiting us: another call only extends the block, and the ticket was not looked at.
    if (errorStatus(first) === 429) return exchangeFailed(429, 429);
    try {
      tokens = await exchangeTicketForTokens(ticket);
      console.info('garmin native sso: exchanged', { loginUrl: 'embed' });
    } catch (second: any) {
      return exchangeFailed(errorStatus(first), errorStatus(second));
    }
  }

  const db = createServerClient();
  try {
    await storeGarminTokens(db, auth.user.athleteId, tokens, 'sso-login', 'sso');
    const { watchResent } = await afterGarminConnect(auth.user.athleteId);
    return NextResponse.json({ ok: true, status: await loadDataSourcesStatus(db, auth.user.athleteId), watchResent });
  } catch (error: any) {
    console.error('garmin native sso: store failed', error?.code);
    reportGarminAuthFailure('connect_save', 500, String(error?.code ?? error?.name ?? 'unknown'), auth.user.athleteId);
    return NextResponse.json({ error: 'save_failed', code: 'save_failed' }, { status: 500 });
  }
}

/** Garmin's refusal, as the app can show it. The exchange itself already reported the step and status. */
function exchangeFailed(first: number | undefined, second: number | undefined): Response {
  console.error('garmin native sso: exchange failed', first, second);
  const statuses = [first, second];
  if (statuses.includes(429)) {
    return NextResponse.json({ error: 'garmin_busy', code: 'garmin_busy', retryAfter: BRAKE_MS / 1000 }, { status: 429 });
  }
  // A 4xx from either try is Garmin's answer about this ticket. None at all: Garmin did not answer.
  if (statuses.some((s) => s != null && s >= 400 && s < 500)) {
    return NextResponse.json({ error: 'garmin_rejected', code: 'garmin_rejected' }, { status: 401 });
  }
  return NextResponse.json({ error: 'garmin_unreachable', code: 'garmin_unreachable' }, { status: 502 });
}
