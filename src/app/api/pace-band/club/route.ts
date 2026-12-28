import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { clubBand } from '@/lib/pace-band/routes';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/pace-band/club → { scope: 'club', secPerKm | null, available, defaultSecPerKm, maxSecPerKm } (staff)
 * PUT /api/pace-band/club { secPerKm: 0..30 | null } (admin only; null clears → the default 2 applies)
 *
 * Flag `pace_band_setting` (off → 404 feature_off); writes refused in view-as (403 view_as).
 * Contract: docs/native-contracts/pace-band.md.
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    return await clubBand(createServerClient(), caller, 'GET');
  } catch (error) {
    console.error('GET /api/pace-band/club error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to read the club pace band'), { status: 500 });
  }
}

export async function PUT(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    return await clubBand(createServerClient(), caller, 'PUT', await request.json().catch(() => null));
  } catch (error) {
    console.error('PUT /api/pace-band/club error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to save the club pace band'), { status: 500 });
  }
}
