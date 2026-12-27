import { NextRequest, NextResponse } from 'next/server';
import { GarminClient } from '@/lib/garmin/client';
import { createServerClient } from '@/lib/supabase/server';
import { resolveGarminTarget, storeGarminAuth } from '@/lib/garmin/store-auth';
import { noteGarminTryFailed } from '@/lib/garmin/connect-tries';
import { connectFailureCode } from '@/lib/data-sources/connect-failure';
import { statusFromError } from '@/lib/outbound/gateway';

// The workouts that waited go to the watch here, next week's after the answer (lib/watch/after-connect.ts).
export const maxDuration = 300;

export const dynamic = 'force-dynamic';

/**
 * Garmin SSO ticket → credential stored on the caller's row. Same contract as
 * /api/garmin/authenticate: a status only, the blob stays on the server.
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
    const tokens = await GarminClient.exchangeTicket(ticket).catch(async (e: unknown) => {
      await noteGarminTryFailed(resolved.target.athleteId, 'website', { code: connectFailureCode(statusFromError(e) ?? undefined), askedGarmin: true });
      throw e;
    });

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
