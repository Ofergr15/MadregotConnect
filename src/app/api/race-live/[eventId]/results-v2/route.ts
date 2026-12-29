import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isFeatureEnabled } from '@/lib/features/server';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { youthWorldActive } from '@/lib/youth/world';
import { internalErrorBody } from '@/lib/api-error';
import { loadRaceResultsV2 } from '@/lib/race-results/server';
import { memberView, pickLocale, staffView } from '@/lib/race-results/view';
import { errorCode } from '@/lib/errors/swallowed';
import { readRunsHidden } from '@/lib/share/mask-server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/race-live/{eventId}/results-v2 — race results where the official time counts (S4, lib/race-results).
 * Verified member; 404 unless `race_results_v2` is on for the caller (default off, staff included).
 *   members → { official[] (ranked by the official time, the watch run beside it as a reference),
 *               unofficial[] (watch only, ranked apart, tagged), noTime[], podium (official only) }
 *   staff   → the same + runners[] with flags (no_run / multiple_candidates / big_gap / attached_run_missing),
 *             every race-day candidate and the staff decision, plus the thresholds used.
 * Opted-out runners are left out for members (as on the board), except the caller; test accounts as in /results.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    const db = createServerClient();
    if (!(await isFeatureEnabled('race_results_v2', caller.athleteId, db).catch(() => false))) {
      return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
    }
    const loaded = await loadRaceResultsV2(db, eventId, caller);
    if (!loaded) return NextResponse.json({ error: 'event not found', code: 'not_found' }, { status: 404 });
    const locale = pickLocale(request);
    const staff = caller.isStaff || caller.isSuperUser;
    if (staff) {
      return NextResponse.json({ enabled: true, ...staffView(loaded.rows, loaded.frame, locale, loaded.linksReady) }, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    const testIds = await testAccountIds(db);
    // + the U21 youth closed world (migration 414): scoped for every non-staff caller while youth exist.
    const sees = (caller.athleteId && testIds.has(caller.athleteId)) || (await youthWorldActive(db, caller)) ? (await callerVisibility(db, caller, testIds)).sees : null;
    const visible = loaded.rows.filter((r) => {
      const self = r.athleteId === caller.athleteId;
      if (r.optOut && !self) return false;
      if (sees) return sees(r.athleteId);
      return !testIds.has(r.athleteId) || self;
    });
    const others = visible.flatMap((r) => (r.watch && r.athleteId !== caller.athleteId ? [r.watch.activityId] : []));
    const hidden = await readRunsHidden(db, others);
    const hidesPace = (r: (typeof visible)[number]) => !!r.watch && r.athleteId !== caller.athleteId && !!hidden.get(r.watch.activityId)?.has('pace');
    return NextResponse.json({ enabled: true, ...memberView(visible, loaded.frame, locale, hidesPace), ...(loaded.missing && { missing: loaded.missing }) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error: unknown) {
    console.error('race results v2 failed', eventId, errorCode(error));
    return NextResponse.json(internalErrorBody('results unavailable'), { status: 500 });
  }
}
