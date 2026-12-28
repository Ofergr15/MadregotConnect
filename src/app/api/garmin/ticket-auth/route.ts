import { NextRequest, NextResponse } from 'next/server';
import { GarminClient } from '@/lib/garmin/client';
import { createServerClient } from '@/lib/supabase/server';
import { resolveGarminTarget, storeGarminAuth } from '@/lib/garmin/store-auth';
import { GARMIN_BRAKE_ERROR, GARMIN_RATE_LIMITED_ERROR } from '@/lib/garmin/auth-mfa';
import { garminBrakeRemaining } from '@/lib/garmin/auth-guard';
import { isLimit, keyFileCode, noteGarminTryFailed, tryAnswer, type TryFailure } from '@/lib/garmin/connect-tries';
import { connectFailureCode } from '@/lib/data-sources/connect-failure';
import { statusFromError } from '@/lib/outbound/gateway';

// The workouts that waited go to the watch here, next week's after the answer (lib/watch/after-connect.ts).
export const maxDuration = 300;

export const dynamic = 'force-dynamic';

/** Why the library's exchange failed. Without the consumer key ("No OAUTH_CONSUMER", or its file not read) Garmin was not asked. */
function whyFailed(e: unknown): TryFailure {
  const err = e as { message?: unknown; config?: { url?: unknown } } | null;
  const status = statusFromError(e) ?? undefined;
  const keyFile = err?.message === 'No OAUTH_CONSUMER' || String(err?.config?.url ?? '').includes('oauth_consumer.json');
  return keyFile ? { code: keyFileCode(status), askedGarmin: false } : { code: connectFailureCode(status), askedGarmin: true };
}

async function failed(athleteId: string, why: TryFailure): Promise<NextResponse> {
  await noteGarminTryFailed(athleteId, 'website', why);
  if (!isLimit(why)) return NextResponse.json({ error: 'Failed to authenticate with Garmin ticket.' }, { status: 401 });
  return NextResponse.json({ error: why.askedGarmin ? GARMIN_RATE_LIMITED_ERROR : GARMIN_BRAKE_ERROR, ...tryAnswer(why) }, { status: 429 });
}

/**
 * Garmin SSO ticket → credential stored on the caller's row. Same contract as
 * /api/garmin/authenticate: a status only, the blob stays on the server, and the same 429 for a limit.
 * Nothing in the site or the app calls it (28.12): /garmin-callback hands its ticket to a window that no longer listens.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const ticket = body?.ticket;
    if (!ticket || typeof ticket !== 'string') {
      return NextResponse.json({ error: 'Ticket is required' }, { status: 400 });
    }

    const supabase = createServerClient();
    const resolved = await resolveGarminTarget(req, supabase, body);
    if ('denied' in resolved) return resolved.denied;

    // The library exchange lives in lib/garmin/client.ts (through the outbound gateway).
    let tokens: Record<string, unknown>;
    try {
      if (garminBrakeRemaining() > 0) return await failed(resolved.target.athleteId, { code: 'rate_limited', askedGarmin: false });
      tokens = await GarminClient.exchangeTicket(ticket);
    } catch (e) {
      console.error('Garmin ticket auth error:', (e as Error | null)?.name, statusFromError(e));
      return failed(resolved.target.athleteId, whyFailed(e));
    }

    const saved = await storeGarminAuth(req, supabase, resolved.target, { email: 'sso-login', tokens }, body?.timeZone);
    if (!saved.ok && !saved.denied) await noteGarminTryFailed(resolved.target.athleteId, 'website', { code: 'save_failed', askedGarmin: true });
    if (!saved.ok) return saved.denied ?? NextResponse.json({ error: 'Failed to save connection' }, { status: 500 });
    return NextResponse.json({ connected: true, watchResent: saved.watchResent });
  } catch (error: any) {
    // Never the error object: it carries the ticket in the request config.
    console.error('Garmin ticket auth error:', error?.name, error?.response?.status);
    return NextResponse.json({ error: 'Failed to authenticate with Garmin ticket.' }, { status: 401 });
  }
}
