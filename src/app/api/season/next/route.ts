import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { readClubRecords } from '@/lib/prs/club-records-store';
import { israelToday } from '@/lib/utils';
import { ownBreaks } from '@/lib/result-approval/readers';
import {
  endingStats, endingWindow, featureOff, loadAnswer, loadPackOf, loadSeasons, pickNext, seasonOn, toSeason,
} from '@/lib/season/change';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/season/next — set 12.12 B5. The season the staff are preparing (or the one just opened),
 * the caller's pack and answer, and the caller's own numbers for the season that ends.
 * → { season: SCSeason | null, me: { pack, answer }, ending: { name, km, runs, prs } | null }
 * Records that were not read: `ending.prs` null and `missing: ['records']`, never 0.
 * Member (JWT identity only); flag `native_season_change` (off → 404 feature_off). Before
 * migration 413: season null. Contract docs/native-contracts/season-change.md.
 */
export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const db = createServerClient();
    if (!(await seasonOn(db, caller.athleteId))) return featureOff();

    const [pack, { rows }] = await Promise.all([loadPackOf(db, caller.athleteId), loadSeasons(db)]);
    const next = pickNext(rows);
    if (!next) return NextResponse.json({ season: null, me: { pack, answer: null }, ending: null });

    const answer = await loadAnswer(db, next.id, caller.athleteId);
    let ending: { name: string; km: number; runs: number; prs: number | null } | null = null;
    let recordsUnread = false;
    if (caller.athleteId) {
      const athleteId = caller.athleteId;
      const w = endingWindow(next, rows, israelToday());
      const [runs, snapshot, waiting] = await Promise.all([
        w.from <= w.to
          ? fetchAllRows<{ start_time: string; distance: number | null }>((from, to) => db.from('athlete_activities')
            .select('start_time, distance')
            .eq('athlete_id', athleteId).or(RUNS_ONLY_OR)
            .gte('start_time', `${w.from}T00:00:00`).lte('start_time', `${w.to}T23:59:59.999`)
            .order('id').range(from, to))
          : Promise.resolve([]),
        readClubRecords(db).catch(() => null),
        // With what the club table leaves out until it is approved: these are the caller's own numbers.
        ownBreaks(db, athleteId),
      ]);
      // The caller's own record breaks only (their numbers, never anyone else's).
      // No snapshot, or one from before it held the breaks: how many is not known, which is not 0.
      recordsUnread = !snapshot?.breaks;
      const breakDates = Object.entries(snapshot?.breaks ?? {}).flatMap(([key, byA]) => (waiting[key] ?? byA[athleteId] ?? []).map((b) => b.date));
      ending = { name: w.name, ...endingStats(runs, breakDates, w.from, w.to), ...(recordsUnread && { prs: null }) };
    }
    return NextResponse.json({ season: toSeason(next), me: { pack, answer }, ending, ...(recordsUnread && { missing: ['records'] }) });
  } catch (err: unknown) {
    console.error('GET /api/season/next error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load the season'), { status: 500 });
  }
}
