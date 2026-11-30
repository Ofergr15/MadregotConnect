import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { liveBoard, optedOutIds, withoutOptedOut } from '@/lib/race-live/server';
import { SPECTATOR_CACHE_CONTROL, spectatorBoard } from '@/lib/race-live/spectator';
import { raceBoardGuard } from '@/lib/race-live/load-guard';
import { clientIp } from '@/lib/academy/intake';
import { internalErrorBody } from '@/lib/api-error';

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
    // Load guard (task 176): per-viewer limit, and a cached snapshot when busy or the DB fails.
    // Inside it, spectators (not on the board themselves) read one shared 5 s snapshot (task 218,
    // lib/race-live/spectator.ts); a runner gets their own full board. RACE_LIVE_SPECTATOR_CACHE=0 turns the snapshot off.
    const viewerKey = caller.athleteId ?? `ip:${clientIp(request.headers)}`;
    let spectator = false;
    const fresh = async () => {
      const fast = process.env.RACE_LIVE_SPECTATOR_CACHE !== '0' ? await spectatorBoard(db, eventId, caller.athleteId) : null;
      if (fast) { spectator = true; return fast; }
      return liveBoard(db, eventId, caller.athleteId);
    };
    const g = await raceBoardGuard.board(viewerKey, eventId, fresh, () => liveBoard(db, eventId, null));
    if (g.kind === 'fresh') {
      return NextResponse.json({ enabled: true, ...g.board }, spectator ? { headers: { 'Cache-Control': SPECTATOR_CACHE_CONTROL } } : undefined);
    }
    if (g.kind === 'cached') {
      // A cached board predates any opt-out since it was built (task 302): recheck with one narrow read.
      // If even that read fails (the DB is down), the board is served as built — it is at most
      // STALE_ON_ERROR_MAX_MS old and this instance already dropped its caches on the opt-out itself.
      const hidden = await optedOutIds(db, eventId).catch(() => [] as string[]);
      return NextResponse.json({ enabled: true, ...withoutOptedOut(g.board, hidden, caller.athleteId), degraded: g.reason, snapshotAt: g.snapshotAt });
    }
    if (g.kind === 'limited') return NextResponse.json({ error: 'rate-limited', code: 'rate_limited' }, { status: 429, headers: { 'retry-after': String(g.retryAfterSec) } });
    throw g.error;
  } catch (error: unknown) {
    // No snapshot to fall back on: say so, never as an empty 200 and never with the DB's text.
    console.error('race board failed', eventId, error);
    return NextResponse.json(internalErrorBody('board unavailable'), { status: 503, headers: { 'retry-after': '10' } });
  }
}
