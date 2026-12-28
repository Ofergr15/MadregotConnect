import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { packBand } from '@/lib/pace-band/routes';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/pace-band/pack/:id → { scope: 'pack', id, name, secPerKm | null, clubSecPerKm | null, available, … }
 * PUT /api/pace-band/pack/:id { secPerKm: 0..30 | null }
 *
 * A leader of THAT pack (pack_leaders) or staff; anyone else 403. Flag `pace_band_setting` (off → 404
 * feature_off); writes refused in view-as. Contract: docs/native-contracts/pace-band.md.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    return await packBand(createServerClient(), caller, (await params).id, 'GET');
  } catch (error) {
    console.error('GET /api/pace-band/pack/[id] error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to read the pack pace band'), { status: 500 });
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    return await packBand(createServerClient(), caller, (await params).id, 'PUT', await request.json().catch(() => null));
  } catch (error) {
    console.error('PUT /api/pace-band/pack/[id] error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to save the pack pace band'), { status: 500 });
  }
}
