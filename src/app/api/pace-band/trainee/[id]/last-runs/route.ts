import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { traineeLastRuns } from '@/lib/pace-band/extras';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/pace-band/trainee/:id/last-runs → { athleteId, name, packId, band: { secPerKm, source }, oldSecPerKm,
 * runs: [{ activityId, date, workoutName, before, after, verdictChanged }], available, defaultSecPerKm, maxSecPerKm }
 *
 * A trainee's last 3 planned runs scored twice (G11c): `before` with the old club rule (academy_settings
 * paceSec, ±10 by default), `after` with their current effective band. Owner, admin, academy manager or the trainee's own
 * academy coach (403 not_your_trainee otherwise; ROLE-AUDIT S4), read-only, writes no
 * match or cache. Flag `pace_band_setting` (off → 404 feature_off). Contract: docs/native-contracts/pace-band-extras.md.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    return await traineeLastRuns(createServerClient(), caller, (await params).id);
  } catch (error) {
    console.error('GET /api/pace-band/trainee/[id]/last-runs error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to read the trainee\'s last runs'), { status: 500 });
  }
}
