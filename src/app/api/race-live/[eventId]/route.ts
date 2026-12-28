import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { youthAthleteIds, youthWorldActive, type YouthRead } from '@/lib/youth/world';
import { isFeatureEnabled } from '@/lib/features/server';
import { liveBoard, optedOutIds, raceStartAt, withoutOptedOut } from '@/lib/race-live/server';
import { spectatorBoard } from '@/lib/race-live/spectator';
import { liveCacheControl, liveWindowOpenForCache } from '@/lib/race-live/cache-headers';
import { raceBoardGuard } from '@/lib/race-live/load-guard';
import { clientIp } from '@/lib/academy/intake';
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

// Test-account ids for the board filter, held 60 s per instance: the board is the hottest read in
// the app on race morning (docs/race-live-perf.md), and the list changes once per App Review.
const TEST_IDS_TTL_MS = 60_000;
let testIdsMemo: { ids: string[]; at: number } | null = null;
// The U21 youth ids (migration 414), held the same 60 s for the same reason. Only a read that
// answered is held: a failed one fails closed for this request and is asked again on the next.
let youthMemo: { youth: YouthRead; at: number } | null = null;
async function boardYouth(db: ReturnType<typeof createServerClient>): Promise<YouthRead> {
  if (youthMemo && Date.now() - youthMemo.at < TEST_IDS_TTL_MS) return youthMemo.youth;
  const youth = await youthAthleteIds(db);
  if (!youth.failed) youthMemo = { youth, at: Date.now() };
  return youth;
}
async function boardTestIds(db: ReturnType<typeof createServerClient>): Promise<string[]> {
  if (testIdsMemo && Date.now() - testIdsMemo.at < TEST_IDS_TTL_MS) return testIdsMemo.ids;
  const ids = [...(await testAccountIds(db))];
  testIdsMemo = { ids, at: Date.now() };
  return ids;
}

// GET the live board. Any verified member with race_live ON (staff always). Off → {enabled:false, startAt},
// which the tab renders as the pre-race content it already has; startAt (race_start_at, null when unset) so the
// app's countdowns use the real gun for every member (owner 01.12). A failed read of it is null, never a 500.
export async function GET(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await params;
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    const db = createServerClient();
    const on = caller.isStaff || caller.isSuperUser || (await isFeatureEnabled('race_live', caller.athleteId, db));
    if (!on) return NextResponse.json({ enabled: false, startAt: await raceStartAt(db, eventId).catch(() => null) });
    // Load guard (task 176): per-viewer limit, and a cached snapshot when busy or the DB fails.
    // Inside it, spectators (not on the board themselves) read one shared 5 s snapshot (task 218,
    // lib/race-live/spectator.ts); a runner gets their own full board. RACE_LIVE_SPECTATOR_CACHE=0 turns the snapshot off.
    const viewerKey = caller.athleteId ?? `ip:${clientIp(request.headers)}`;
    const fresh = async () => {
      const fast = process.env.RACE_LIVE_SPECTATOR_CACHE !== '0' ? await spectatorBoard(db, eventId, caller.athleteId) : null;
      return fast ?? liveBoard(db, eventId, caller.athleteId);
    };
    const g = await raceBoardGuard.board(viewerKey, eventId, fresh, () => liveBoard(db, eventId, null));
    // d0112: no-store inside the race window so the native 30 s refresh never reuses a copy;
    // max-age=30 outside it (lib/race-live/cache-headers.ts). Same rule for every 200 board.
    const headers = (b: { active?: boolean; windowEnd?: string | null }) => ({ 'Cache-Control': liveCacheControl(liveWindowOpenForCache(b, Date.now())) });
    // Test accounts (migration 201 — the App Review account) are on nobody's board but their own.
    const testHidden = caller.isStaff ? [] : await boardTestIds(db);
    // And the other way (App Review, 01.12): a test-account caller sees only itself + its demo
    // group on the board — no real runner's name or position. Free for everyone else: the check
    // is against the memoised ids, and only a test caller pays the roster read.
    // + the U21 youth closed world (migration 414): while any youth exist, every non-staff board is scoped.
    const sees = (caller.athleteId && testHidden.includes(caller.athleteId)) || (await youthWorldActive(db, caller, caller.isStaff ? undefined : await boardYouth(db)))
      ? (await callerVisibility(db, caller, new Set(testHidden))).sees
      : null;
    const scoped = <B extends { runners: Array<{ athleteId: string }> }>(b: B): B => (sees ? { ...b, runners: b.runners.filter((r) => sees(r.athleteId)) } : b);
    if (g.kind === 'fresh') {
      return NextResponse.json({ enabled: true, ...scoped(withoutOptedOut(g.board, sees ? [] : testHidden, caller.athleteId)) }, { headers: headers(g.board) });
    }
    if (g.kind === 'cached') {
      // A cached board predates any opt-out since it was built (task 302): recheck with one narrow read.
      // If even that read fails (the DB is down), the board is served as built — it is at most
      // STALE_ON_ERROR_MAX_MS old and this instance already dropped its caches on the opt-out itself.
      const hidden = await optedOutIds(db, eventId).catch(() => [] as string[]);
      return NextResponse.json({ enabled: true, ...scoped(withoutOptedOut(g.board, sees ? hidden : [...hidden, ...testHidden], caller.athleteId)), degraded: g.reason, snapshotAt: g.snapshotAt }, { headers: headers(g.board) });
    }
    if (g.kind === 'limited') return NextResponse.json({ error: 'rate-limited', code: 'rate_limited' }, { status: 429, headers: { 'retry-after': String(g.retryAfterSec) } });
    throw g.error;
  } catch (error: unknown) {
    // No snapshot to fall back on: say so, never as an empty 200 and never with the DB's text.
    console.error('race board failed', eventId, errorCode(error));
    return NextResponse.json(internalErrorBody('board unavailable'), { status: 503, headers: { 'retry-after': '10' } });
  }
}
