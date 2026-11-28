import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { liveBoard } from '@/lib/race-live/server';
import { SPECTATOR_CACHE_CONTROL, spectatorBoard } from '@/lib/race-live/spectator';

export const dynamic = 'force-dynamic';

// GET the live board. Any verified member with race_live ON (staff always). Off → {enabled:false},
// which the tab renders as the pre-race content it already has.
export async function GET(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    const db = createServerClient();
    const on = caller.isStaff || caller.isSuperUser || (await isFeatureEnabled('race_live', caller.athleteId, db));
    if (!on) return NextResponse.json({ enabled: false });
    // Spectators (not on the board themselves) read one shared 5 s snapshot (task 218,
    // lib/race-live/spectator.ts); a runner gets their own full board. RACE_LIVE_SPECTATOR_CACHE=0 turns it off.
    const fast = process.env.RACE_LIVE_SPECTATOR_CACHE !== '0' ? await spectatorBoard(db, eventId, caller.athleteId) : null;
    if (fast) return NextResponse.json({ enabled: true, ...fast }, { headers: { 'Cache-Control': SPECTATOR_CACHE_CONTROL } });
    const board = await liveBoard(db, eventId, caller.athleteId);
    return NextResponse.json({ enabled: true, ...board });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || 'board failed' }, { status: 500 });
  }
}
