import { NextResponse } from 'next/server';
import { internalErrorBody } from '@/lib/api-error';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { israelToday } from '@/lib/utils';
import { readResults, readSuggestions } from '@/lib/champions/server';
import { gateChampions } from '@/lib/champions/approval';
import { settleLater, tableMode } from '@/lib/result-approval/tables';
import { leaderboardOptOutIds } from '@/lib/records/opt-out';
import { CHAMP_DISTANCES, board, isExternalRunnerId, type ChampScope, type ChampSex } from '@/lib/champions/table';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/club/champions — אלופי המדרגות for any member: per distance × men / women /
 * all × this year / all time, the top 10 and the caller's own place. Official race
 * times only (race_results, staff-approved).
 */
export async function GET(request: Request) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  try {
    const db = createServerClient();
    const canManage = caller.isStaff || caller.isSuperUser;
    // None of these needs another's answer, so they go out together. Each is still awaited, errors and
    // all, where it always was; the no-op catch only keeps an early failure from being "unhandled".
    const visRead = callerVisibility(db, caller);
    visRead.catch(() => {});
    const optOutRead = leaderboardOptOutIds(db);
    optOutRead.catch(() => {});
    const usedRead = canManage
      ? Promise.resolve(db.from('race_results').select('activity_id').not('activity_id', 'is', null))
      : null;
    usedRead?.catch(() => {});
    // `club_result_approval` (off): a result that would enter a top 10 is not here until an admin approved it.
    const modeRead = tableMode(db, 'champions');
    const read = await readResults(db);
    const { ready } = read;
    const gate = await gateChampions(db, read, { readOnly: !!caller.viewingAsBy, mode: modeRead });
    // Not known what may be shown: no list, and never the open one.
    if (gate.mode === 'unknown') return NextResponse.json({ error: 'Champions are not available right now', code: 'unavailable' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
    settleLater(gate);
    const allRows = gate.rows;
    // Test accounts (migration 201) stay off the boards for other members; staff keep them.
    const hiddenTest = (await visRead).hidden;
    // Opted out of the boards (migration 195): off the champions too, except to themselves (task 213).
    const optedOut = allRows.some((r) => !isExternalRunnerId(r.athleteId)) ? await optOutRead : new Set<string>();
    const rows = allRows.filter((r) => !hiddenTest.has(r.athleteId) && (!optedOut.has(r.athleteId) || r.athleteId === caller.athleteId));
    const today = israelToday();
    const boards: Record<string, ReturnType<typeof board>> = {};
    for (const distance of CHAMP_DISTANCES)
      for (const sex of ['men', 'women', 'all'] as ChampSex[])
        for (const scope of ['year', 'all'] as ChampScope[])
          boards[`${distance}:${sex}:${scope}`] = board(rows, { distance, sex, scope, today, viewerId: caller.athleteId });
    // Staff see how many race-day runs wait for them — every result goes through approval.
    let pending = 0;
    if (usedRead && ready) {
      const { data: used } = await usedRead;
      pending = (await readSuggestions(db, new Set(((used || []) as { activity_id: string }[]).map((r) => r.activity_id))).catch(() => [])).length;
    }
    return NextResponse.json({ ready, today, boards, canManage, pending });
  } catch (err: unknown) {
    // readResults rethrows a PostgrestError; it went out as Next's bare 500. The log gets
    // the real error, the caller a fixed body with a code — never Supabase's text (T111).
    console.error('GET /api/club/champions error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load champions'), { status: 500 });
  }
}
