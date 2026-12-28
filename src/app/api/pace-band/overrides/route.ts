import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { bandOverrides } from '@/lib/pace-band/extras';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/pace-band/overrides → { club: { secPerKm | null }, packs: [{ packId, name, secPerKm, members }],
 * trainees: [{ athleteId, name, packId, packName, secPerKm }], available, defaultSecPerKm, maxSecPerKm }
 *
 * Who overrides the club band (G11a). Staff only, read-only. Flag `pace_band_setting` (off → 404
 * feature_off). Contract: docs/native-contracts/pace-band-extras.md.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    return await bandOverrides(createServerClient(), caller);
  } catch (error) {
    console.error('GET /api/pace-band/overrides error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to read the pace band overrides'), { status: 500 });
  }
}
