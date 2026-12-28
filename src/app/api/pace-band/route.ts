import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { getEffectiveBand } from '@/lib/pace-band/routes';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/pace-band[?athleteId=<uuid>] → { athleteId, secPerKm, source, packId, layers, available, defaultSecPerKm, maxSecPerKm }
 *
 * The pace band that applies to one runner (trainee > pack > club > default 2 s/km) and the layer it
 * came from. No athleteId = the caller. Own band, or staff (403 otherwise). Flag `pace_band_setting`
 * (off → 404 feature_off). Contract: docs/native-contracts/pace-band.md.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    return await getEffectiveBand(createServerClient(), caller, new URL(request.url).searchParams.get('athleteId'));
  } catch (error) {
    console.error('GET /api/pace-band error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to read the pace band'), { status: 500 });
  }
}
