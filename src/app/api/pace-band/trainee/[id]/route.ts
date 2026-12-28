import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { traineeBand } from '@/lib/pace-band/routes';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * PUT /api/pace-band/trainee/:id { secPerKm: 0..30 | null } → { scope: 'trainee', id, secPerKm, … }
 *
 * That trainee's own coach, or staff above a single coach (owner, admin, academy manager, club coach).
 * An academy coach of someone else 403 not_your_trainee; a runner or pack leader 403. Read the result
 * with GET /api/pace-band?athleteId=. Flag `pace_band_setting` (off → 404 feature_off); refused in
 * view-as. Contract: docs/native-contracts/pace-band.md.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    return await traineeBand(createServerClient(), caller, (await params).id, await request.json().catch(() => null));
  } catch (error) {
    console.error('PUT /api/pace-band/trainee/[id] error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to save the trainee pace band'), { status: 500 });
  }
}
