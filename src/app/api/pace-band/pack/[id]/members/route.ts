import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { packMembersBand } from '@/lib/pace-band/extras';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/pace-band/pack/:id/members → { packId, name, packSecPerKm | null, clubSecPerKm | null,
 * members: [{ athleteId, name, secPerKm, source }], available, defaultSecPerKm, maxSecPerKm }
 *
 * A pack's members, each with the band that grades them and the layer it came from (G11b). Staff only,
 * read-only. Flag `pace_band_setting` (off → 404 feature_off). Contract: docs/native-contracts/pace-band-extras.md.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    return await packMembersBand(createServerClient(), caller, (await params).id);
  } catch (error) {
    console.error('GET /api/pace-band/pack/[id]/members error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to read the pack members\' pace bands'), { status: 500 });
  }
}
