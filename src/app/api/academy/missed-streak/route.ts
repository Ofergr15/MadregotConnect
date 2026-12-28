/**
 * GET /api/academy/missed-streak?athleteId= — the top of one trainee's page: how many planned runs they missed in a row.
 *
 * The trainee's own academy coaches and the academy's managers only (requireTraineeAccess). `person` when they are on the
 * list, `noData` when it is not known, neither when there is nothing to say (also for somebody injured, on a break or
 * under 21). 404 while `academy_missed_streak` is off for the caller. Reads only.
 */
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireTraineeAccess } from '@/lib/academy/pairing-server';
import { MISSED_STREAK_FEATURE, missedForScreen } from '@/lib/academy/missed-streak-server';
import { isFeatureEnabled } from '@/lib/features/server';
import { israelToday } from '@/lib/utils';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const athleteId = new URL(request.url).searchParams.get('athleteId');
    if (!athleteId) return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });
    const { denied, caller, pair } = await requireTraineeAccess(request, athleteId);
    if (denied) return denied;
    const db = createServerClient();
    if (!(await isFeatureEnabled(MISSED_STREAK_FEATURE, caller.athleteId, db))) {
      return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
    }
    const today = israelToday();
    if (!pair?.isAcademy) return NextResponse.json({ today, person: null, noData: null });
    const { threshold, people, noData } = await missedForScreen(db, [athleteId], today);
    return NextResponse.json({ today, threshold, person: people[0] ?? null, noData: noData[0] ?? null });
  } catch (error) {
    console.error('missed-streak error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to read the missed workouts' }, { status: 500 });
  }
}
