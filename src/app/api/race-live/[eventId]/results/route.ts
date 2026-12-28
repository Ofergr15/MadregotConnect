import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { youthWorldActive } from '@/lib/youth/world';
import { isFeatureEnabled } from '@/lib/features/server';
import { loadRaceResults } from '@/lib/race-live/results';
import { liveCacheControl, liveWindowOpenForCache } from '@/lib/race-live/cache-headers';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// GET → the post-race results data: one reconciled finish time per runner (staff-typed chip
// time > Garmin activity > Strava activity > other live finish split), every source next to it. Same gate as the live board:
// any verified member with race_live on (staff always); opted-out runners absent, except self.
export async function GET(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    const db = createServerClient();
    const on = caller.isStaff || caller.isSuperUser || (await isFeatureEnabled('race_live', caller.athleteId, db));
    if (!on) return NextResponse.json({ enabled: false });
    // d0112: the window decides the Cache-Control (no-store inside it, max-age=30 outside). One
    // small keyed read next to the results; if it fails the answer is no-store (fresh is the safe side).
    const [loaded, cfg, testIds] = await Promise.all([
      loadRaceResults(db, eventId, caller.athleteId, caller),
      (async () => db.from('race_live_config').select('active, poll_to').eq('event_id', eventId).maybeSingle())()
        .then((r) => (r.error ? null : r), () => null),
      caller.isStaff ? Promise.resolve(new Set<string>()) : testAccountIds(db),
    ]);
    // Test accounts (migration 201 — the App Review account) are in nobody's results but their own.
    // And the other way (App Review, 01.12): a test-account caller gets only itself + its demo group.
    // + the U21 youth closed world (migration 414): scoped for every non-staff caller while youth exist.
    const sees = (caller.athleteId && testIds.has(caller.athleteId)) || (await youthWorldActive(db, caller)) ? (await callerVisibility(db, caller, testIds)).sees : null;
    const results = sees
      ? { ...loaded, runners: loaded.runners.filter((r) => sees(r.athleteId)) }
      : testIds.size
        ? { ...loaded, runners: loaded.runners.filter((r) => !testIds.has(r.athleteId) || r.athleteId === caller.athleteId) }
        : loaded;
    const open = !cfg || liveWindowOpenForCache(cfg.data ? { active: !!cfg.data.active, windowEnd: cfg.data.poll_to ?? null } : null, Date.now());
    return NextResponse.json({ enabled: true, ...results }, { headers: { 'Cache-Control': loaded.missing ? 'no-store' : liveCacheControl(open) } });
  } catch (error: any) {
    console.error('race results failed', errorCode(error));
    return NextResponse.json({ error: 'results unavailable', code: 'unavailable' }, { status: 503, headers: { 'retry-after': '10' } });
  }
}
