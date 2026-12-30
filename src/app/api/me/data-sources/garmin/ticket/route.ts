import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { accountNotActiveResponse } from '@/lib/auth/account-inactive';
import { requireAthleteOrPending, requireAthleteOrPendingError } from '@/lib/auth/garmin-connect-gate';
import { exchangeOauth1ForTokens, exchangeTicketForTokens } from '@/lib/garmin/auth-mfa';
import {
  BRAKE_MS, errorStatus, garminBrakeRemaining, garminRetryAfterSec, reportGarminAuthFailure, type GarminAuthStep,
} from '@/lib/garmin/auth-guard';
import { connectFailureCode, recordConnectFailure, type ConnectFailureCode } from '@/lib/data-sources/connect-failure';
import { GARMIN_RETURN, isPlausibleGarminTicket, parseAppOauth1, parseAppOauth2 } from '@/lib/data-sources/native';
import { loadDataSourcesStatus, storeGarminTokens } from '@/lib/data-sources/server';
import { failureAccountedFor } from '@/lib/sentry/report-route-error';
import { afterGarminConnect } from '@/lib/data-sources/after-connect';
import { brakeSeconds, keyFileCode, noteGarminConnectedInApp, noteGarminTryFailed } from '@/lib/garmin/connect-tries';

// The workouts that waited go to the watch here, next week's after the answer (lib/watch/after-connect.ts).
export const maxDuration = 300;

export const dynamic = 'force-dynamic';

/**
 * POST /api/me/data-sources/garmin/ticket  { ticket }
 *
 * Exchanges a Garmin SSO ticket and writes `athletes.garmin_auth` server-side.
 * Self-only (JWT), a caller whose own join request is waiting included
 * (lib/auth/garmin-connect-gate.ts; 403 code 'account_not_active' otherwise). Unlike /api/garmin/ticket-auth, the encrypted blob is NOT
 * returned — the response is the same status GET serves.
 *
 * `{ oauth1: { oauth_token, oauth_token_secret, mfa_token?, mfa_expiration_timestamp?, domain? } }` instead of `ticket`: the app made
 * Garmin's `preauthorized` call itself (Garmin limits our shared server address on it), so only `exchange/user/2.0` is made here.
 * Same gate, same storage, same answers. The token and secret are never logged, reported or returned.
 *
 * The ticket was issued for GARMIN_RETURN and is exchanged with the same address. No answer or a 5xx is
 * tried once more: Garmin has not looked at the ticket yet. A refusal is final, a ticket is single-use.
 *
 * A failure says which one it was, so the app can: 401 `garmin_rejected` (Garmin refused the
 * ticket), 429 `garmin_busy` (Garmin limits us, wait), 502 `garmin_unreachable` (no answer),
 * 500 `save_failed` (ours). Each leaves a trace, a time and a code (lib/data-sources/connect-failure), and at most
 * one Sentry event per member per hour, by athlete id.
 *
 * On a 429: `retryAfter` is what the app counts down, as before, and `garminRetryAfterSec` is Garmin's own figure when it
 * gave one (apps that don't know it ignore it). `askedGarmin`: did Garmin itself say it. While our brake holds Garmin is not asked
 * at all: false, with `retryAfterSec` (1 to 60) left of the brake, and nothing is kept on the member as a try Garmin refused.
 */
export async function POST(request: Request) {
  const auth = await requireAthleteOrPending(request);
  if (!auth.ok) return requireAthleteOrPendingError(auth);
  const body = await request.json().catch(() => ({}));
  // Either the ticket (older builds, and the fallback) or `oauth1`: the app already made the `preauthorized` call from the member's
  // phone and only the OAuth2 exchange is left to us. Never both: a body that carries both is the ticket's, as before.
  const ticket = body?.ticket;
  const appOauth1 = ticket === undefined && body?.oauth1 !== undefined ? parseAppOauth1(body.oauth1) : null;
  if (appOauth1 === null && !isPlausibleGarminTicket(ticket)) {
    return NextResponse.json({ error: ticket === undefined && body?.oauth1 !== undefined ? 'invalid oauth1' : 'invalid ticket' }, { status: 400 });
  }
  // The phone made the exchange too: nothing is asked of Garmin here, so no brake and no 429 of ours.
  const appOauth2 = appOauth1 && body?.oauth2 !== undefined ? parseAppOauth2(body.oauth2) : null;
  if (appOauth1 && body?.oauth2 !== undefined && !appOauth2) return NextResponse.json({ error: 'invalid oauth2', code: 'invalid_oauth2' }, { status: 400 });

  const athleteId = auth.user.athleteId;
  const db = createServerClient();
  const braked = appOauth2 ? 0 : garminBrakeRemaining();
  if (braked > 0) {
    await noteGarminTryFailed(athleteId, 'app', { code: 'rate_limited', askedGarmin: false });
    return busy(Math.ceil(braked / 1000), null, false);
  }

  let tokens: unknown;
  try {
    tokens = appOauth2 ? { oauth1: appOauth1, oauth2: appOauth2 } : appOauth1 ? await exchangeOauth1OnceMore(appOauth1) : await exchangeOnceMore(ticket);
  } catch (error) {
    const status = errorStatus(error);
    const at = error as { garminStep?: GarminAuthStep; garminPath?: string } | null;
    // The consumer key is not on Garmin's host: without it Garmin was never asked.
    const asked = at?.garminStep !== 'oauth_consumer';
    const code = asked ? connectFailureCode(status, saysTicketSpent(error)) : 'no_answer';
    await noteGarminTryFailed(athleteId, 'app', { code: asked ? code : keyFileCode(status), askedGarmin: asked });
    // A limit on the key's file is no try of theirs that failed: reported, and nothing kept on the member.
    if (!asked && status === 429) reportGarminAuthFailure('oauth_consumer', status, at?.garminPath ?? '', null, false, false);
    else await noteFailure(db, athleteId, code, { step: at?.garminStep ?? 'oauth_preauthorized', status, path: at?.garminPath ?? '' });
    return exchangeFailed(status, garminRetryAfterSec(error), asked);
  }

  let stored = false;
  try {
    const saved = await storeGarminTokens(db, auth.user.athleteId, tokens, 'sso-login', 'sso', body?.timeZone);
    // Removed during the exchange: the refusal the gate above gives.
    if (saved === 'removed') return accountNotActiveResponse();
    stored = true;
    await noteGarminConnectedInApp(athleteId);
    const { watchResent } = await afterGarminConnect(auth.user.athleteId, body?.timeZone, { background: !!appOauth2 });
    return NextResponse.json({ ok: true, status: await loadDataSourcesStatus(db, auth.user.athleteId, { done: true }), watchResent });
  } catch (error: any) {
    console.error('garmin native sso: store failed', error?.code);
    if (!stored) await noteGarminTryFailed(athleteId, 'app', { code: 'save_failed', askedGarmin: true });
    await noteFailure(db, athleteId, 'save_failed', { step: 'connect_save', status: 500, path: String(error?.code ?? error?.name ?? 'unknown') });
    return NextResponse.json({ error: 'save_failed', code: 'save_failed' }, { status: 500 });
  }
}

/** The app's own OAuth1 token: only the exchange is ours. A 5xx or no answer is asked once more; a 429 is final (retryOn429 inside already waited once). */
async function exchangeOauth1OnceMore(oauth1: NonNullable<ReturnType<typeof parseAppOauth1>>): Promise<unknown> {
  try {
    return await exchangeOauth1ForTokens(oauth1, undefined, true);
  } catch (error) {
    const status = errorStatus(error);
    if (status != null && status < 500) throw error;
    return exchangeOauth1ForTokens(oauth1, undefined, true);
  }
}

async function exchangeOnceMore(ticket: string): Promise<unknown> {
  try {
    return await exchangeTicketForTokens(ticket, GARMIN_RETURN, { quiet: true });
  } catch (error) {
    const status = errorStatus(error);
    if (status != null && status < 500) throw error;
    return exchangeTicketForTokens(ticket, GARMIN_RETURN, { quiet: true });
  }
}

type Db = ReturnType<typeof createServerClient>;

async function noteFailure(
  db: Db, athleteId: string, code: ConnectFailureCode, at: { step: GarminAuthStep; status: number | undefined; path: string },
): Promise<void> {
  const { alert } = await recordConnectFailure(db, 'garmin', athleteId, code);
  // Never trips the brake again: Garmin's own 429 tripped it inside the exchange.
  if (alert) reportGarminAuthFailure(at.step, at.status, at.path, athleteId, false, false);
}

/** Garmin's words for a ticket it already took or that ran out. Read here, never kept. A guess: anything else is a refusal. */
function saysTicketSpent(error: unknown): boolean {
  const data = (error as { response?: { data?: unknown } } | null)?.response?.data;
  const text = typeof data === 'string' ? data : data ? JSON.stringify(data) : '';
  return /ticket/i.test(text) && /expired|not recogni[sz]ed|invalid[_ ]?ticket|already (been )?used/i.test(text);
}

function busy(retryAfter: number, garminSays: number | null, askedGarmin: boolean): Response {
  return NextResponse.json(
    { error: 'garmin_busy', code: 'garmin_busy', retryAfter, askedGarmin,
      ...(askedGarmin ? {} : { retryAfterSec: brakeSeconds(retryAfter * 1000) }), ...(garminSays == null ? {} : { garminRetryAfterSec: garminSays }) },
    { status: 429 },
  );
}

/** Garmin's refusal, as the app can show it. */
function exchangeFailed(status: number | undefined, garminSays: number | null, asked: boolean): Response {
  console.error('garmin native sso: exchange failed', status);
  if (status === 429) return busy(BRAKE_MS / 1000, garminSays, asked);
  // A 4xx is Garmin's answer about this ticket. None, or a 5xx: Garmin did not really answer.
  if (status != null && status >= 400 && status < 500) {
    return NextResponse.json({ error: 'garmin_rejected', code: 'garmin_rejected' }, { status: 401 });
  }
  // Garmin's outage, not ours: noteFailure sent the one event an hour this member gets. The 502 was a second one per try.
  failureAccountedFor(null);
  return NextResponse.json({ error: 'garmin_unreachable', code: 'garmin_unreachable' }, { status: 502 });
}
