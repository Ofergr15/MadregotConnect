import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { u21Among } from '@/lib/academy/u21';
import { loadOwnLoadSleep } from '@/lib/load-sleep/server';
import { internalErrorBody } from '@/lib/api-error';
import { reportRouteError } from '@/lib/sentry/report-route-error';

export const dynamic = 'force-dynamic';

/**
 * GET /api/load-sleep → { load, sleep } (lib/load-sleep/model.ts, R168)
 *
 * The caller's OWN numbers. There is no way to ask for somebody else's, for staff too, and not in "view as" (404). 404 under 21, read now; not known =
 * an error, not an answer. Runs that came only from Strava are not counted, and `load` says how many. Behind
 * `own_load_sleep` (off by default), resolved for the caller: 404 while it is off. Health data: never cached or logged.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const notFound = () => NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
  // "View as": the caller's id is the viewed person's, and these numbers are for nobody but them.
  if (caller.viewingAsBy) return notFound();
  if (!caller.athleteId) return notFound();
  if (!(await isFeatureEnabled('own_load_sleep', caller.athleteId).catch(() => false))) return notFound();
  try {
    const db = createServerClient();
    if ((await u21Among(db, [caller.athleteId])).has(caller.athleteId)) return notFound();
    return NextResponse.json(await loadOwnLoadSleep(db, caller.athleteId), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[load-sleep] failed:', error);
    reportRouteError('load-sleep', error);
    return NextResponse.json(internalErrorBody('Failed to load the numbers'), { status: 500 });
  }
}
