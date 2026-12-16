import { internalErrorBody } from '@/lib/api-error';
import { NextResponse } from 'next/server';
import { onlineGate, onlineHome, trackLayerOn } from '@/lib/academy/online-server';

export const dynamic = 'force-dynamic';

// GET /api/academy/online/me → { track, coach, season, content, events, goals }
//
// The online academy as the member sees it (native r-academy-online, flag native_academy_online, off → 404).
// The caller's own data only — identity from the JWT, nothing taken from the query. Not in the academy → 403.
// With academy_online_track on (item 14): + trackSource, zoom { cohort, meetings }, and no Zoom link for a
// frontal trainee. Contract: docs/native-contracts/academy-online.md + academy-online-track.md.
export async function GET(request: Request) {
  const g = await onlineGate(request);
  if (g.denied) return g.denied;
  try {
    const athleteId = g.caller.athleteId as string;
    return await onlineHome(g.db, athleteId, await trackLayerOn(g.db, athleteId));
  } catch (error) {
    console.error('[academy/online/me] GET failed:', error);
    return NextResponse.json(internalErrorBody('Failed to load the online academy'), { status: 500 });
  }
}
