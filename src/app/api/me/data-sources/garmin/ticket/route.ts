import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireAthleteOrPending, requireAthleteOrPendingError } from '@/lib/auth/garmin-connect-gate';
import { exchangeTicketForTokens } from '@/lib/garmin/auth-mfa';
import { BRAKE_MS, errorStatus, reportGarminAuthFailure } from '@/lib/garmin/auth-guard';
import { GARMIN_RETURN, isPlausibleGarminTicket } from '@/lib/data-sources/native';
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
 * The ticket was issued for GARMIN_RETURN and is exchanged with the same address. No answer or a 5xx is
 * tried once more: Garmin has not looked at the ticket yet. A refusal is final, a ticket is single-use.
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
    tokens = await exchangeOnceMore(ticket);
  } catch (error) {
    return exchangeFailed(errorStatus(error));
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

async function exchangeOnceMore(ticket: string): Promise<unknown> {
  try {
    return await exchangeTicketForTokens(ticket, GARMIN_RETURN);
  } catch (error) {
    const status = errorStatus(error);
    if (status != null && status < 500) throw error;
    return exchangeTicketForTokens(ticket, GARMIN_RETURN);
  }
}

/** Garmin's refusal, as the app can show it. The exchange itself already reported the step and status. */
function exchangeFailed(status: number | undefined): Response {
  console.error('garmin native sso: exchange failed', status);
  if (status === 429) {
    return NextResponse.json({ error: 'garmin_busy', code: 'garmin_busy', retryAfter: BRAKE_MS / 1000 }, { status: 429 });
  }
  // A 4xx is Garmin's answer about this ticket. None, or a 5xx: Garmin did not really answer.
  if (status != null && status >= 400 && status < 500) {
    return NextResponse.json({ error: 'garmin_rejected', code: 'garmin_rejected' }, { status: 401 });
  }
  return NextResponse.json({ error: 'garmin_unreachable', code: 'garmin_unreachable' }, { status: 502 });
}
