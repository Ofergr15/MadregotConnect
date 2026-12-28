import { after, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { loadClubMonthly, loadClubNumbers } from '@/lib/club-numbers/server';
import { parseWindow } from '@/lib/club-numbers/monthly';
import { isFeatureEnabled } from '@/lib/features/server';
import { hasAgeCounts, withAgeGroups, withoutAgeCounts } from '@/lib/club-numbers/ages';
import { runsOnceOn } from '@/lib/club/runs-once';
import { FRESH_MS, ageGroupsSwitch, clubManagers, isClubAdmin, mayViewNumbers, mayViewPartnerOrders, readSnapshot, snapshotIsCurrent, snapshotKey, writeSnapshot } from '@/lib/club-numbers/access';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET /api/admin/club-numbers — "מדרגות במספרים" (lib/club-numbers), for the admin and the
// "מנהלי מדרגות". Answers from the kept snapshot at once; a stale one is refreshed after the
// reply (lib/club-numbers/access). One kept in an earlier month, and `?fresh=1`, recompute before answering.
// `?window=3m|12m|ytd|all` answers the monthly series instead (lib/club-numbers/monthly), same
// gate, its own snapshot per window.
// `club_numbers_age_groups` on: `insights.ageGroups` [{ group, count }], count null = not shown (lib/club-numbers/ages). The
// kept copy then also has the four counts, which are never in an answer; one from before the switch is worked out again.
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const params = new URL(request.url).searchParams;
  const rawWindow = params.get('window');
  const window = parseWindow(rawWindow);
  if (rawWindow != null && !window) return NextResponse.json({ error: 'window must be one of 3m, 12m, ytd, all' }, { status: 400 });
  const supabase = createServerClient();
  // Task 81: the weekly figures follow the activity week (Mon–Sun) when the flag is on for the
  // caller (set it at club scope so every manager sees the same anchor). It is
  // read per caller; its own snapshot key, so flipping the flag never serves the other anchor's numbers.
  // `club_runs_once`: a run that came from Garmin and from Strava counts once; its own snapshot keys too.
  const [monday, runsOnce] = await Promise.all([
    !window && isFeatureEnabled('club_numbers_activity_week', caller.athleteId).catch(() => false),
    runsOnceOn(supabase),
  ]);
  const key = monday ? `${snapshotKey(window, runsOnce)}:monday` : snapshotKey(window, runsOnce);
  const [allowed, snap, groups] = await Promise.all([mayViewNumbers(supabase, caller), readSnapshot(supabase, key), window ? 'off' as const : ageGroupsSwitch(supabase)]);
  const load = (s: ReturnType<typeof createServerClient>) => (window ? loadClubMonthly(s, window, undefined, runsOnce) : loadClubNumbers(s, undefined, monday ? 'monday' : 'sunday', groups === 'on', runsOnce));
  if (!allowed) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const admin = isClubAdmin(caller);
  // `partners` gates the "שותפויות" tab with the partner-orders route's own rule (ROLE-AUDIT S12).
  const access = { admin, partners: admin && mayViewPartnerOrders(caller), managers: admin ? await clubManagers(supabase) : [] };
  const fresh = params.get('fresh') === '1';
  const out = (body: object) => (groups === 'off' ? withoutAgeCounts(body) : withAgeGroups(body));
  try {
    if (snap && !fresh && snapshotIsCurrent(snap) && (groups !== 'on' || hasAgeCounts(snap.body))) {
      if (Date.now() - snap.at > FRESH_MS) after(async () => { try { await writeSnapshot(supabase, await load(supabase), key); } catch (e) { console.error('[club-numbers] refresh failed:', errorCode(e)); } });
      return NextResponse.json({ ...out(snap.body as object), access, asOf: new Date(snap.at).toISOString() });
    }
    const body = await load(supabase);
    await writeSnapshot(supabase, body, key);
    return NextResponse.json({ ...out(body), access, asOf: new Date().toISOString() });
  } catch (error) {
    console.error('[club-numbers] load failed:', errorCode(error));
    return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  }
}
