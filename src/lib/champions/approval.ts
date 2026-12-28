import type { SupabaseClient } from '@supabase/supabase-js';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { pendingAthleteIds } from '@/lib/auth/pending-athletes';
import { mentionToken } from '@/lib/feed/mentions';
import { publishClubPost } from '@/lib/publish/server';
import { leaderboardOptOutIds } from '@/lib/records/opt-out';
import { raceKey } from '@/lib/result-approval/rule';
import type { ApprovalMode } from '@/lib/result-approval/store';
import { formerIds, gateTable, noGate, type Gate, type TableRow } from '@/lib/result-approval/tables';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { clubHiddenIds } from '@/lib/youth/world';
import { readResults, type ChampionsRead } from './server';
import { DISTANCE_LONG, TOP, enteredVerb, fmtRaceTime, isMan, isWoman, placeOf, type ResultRow } from './table';
import { errorCode } from '@/lib/errors/swallowed';

/** The champions table under `club_result_approval` (off: the very same rows). */

/** `rows`: what may be shown. `all`: with the held ones. */
export interface ChampionsGate extends Gate { rows: ResultRow[]; all: ResultRow[]; meta: ChampionsRead['meta'] }

export async function gateChampions(db: SupabaseClient, first: ChampionsRead, o: { readOnly?: boolean; mode?: Promise<ApprovalMode> } = {}): Promise<ChampionsGate> {
  let read = first;
  if (!read.ready) return { ...noGate('off'), rows: read.rows, all: read.rows, meta: read.meta };
  const year = israelToday().slice(0, 4);
  const gate = await gateTable(db as never, 'champions', async () => {
    // The first day and what is let go are decided over every row, and not over the first 1,000.
    if (first.cut) read = await readResults(db, { all: true });
    // Without the app's runners the first day would approve half a table, and later days would let go of rows that still wait.
    if (read.whole === false) throw new Error('athletes not read');
    const [outside, former, optedOut, pending] = await Promise.all([clubHiddenIds(db, testAccountIds(db, { orThrow: true })), formerIds(db as never), leaderboardOptOutIds(db as never), pendingAthleteIds(db)]);
    // Who is on nobody's board is not asked about either: their rows go on as they are.
    return read.rows.filter((r) => !outside.has(r.athleteId)).map((r): TableRow => ({
      former: former.has(r.athleteId), resultKey: raceKey(r.id), bucket: r.distance, personId: r.athleteId, athleteId: r.external ? null : r.athleteId, runnerName: r.external ? r.name : null, accountName: r.external ? null : r.name,
      sex: isWoman(r.gender) ? 'f' : isMan(r.gender) ? 'm' : null, visible: !optedOut.has(r.athleteId) && !pending.has(r.athleteId),
      seconds: r.seconds, date: r.raceDate, activityId: read.meta?.get(r.id)?.activityId ?? null, createdAt: read.meta?.get(r.id)?.createdAt ?? null,
      scopes: r.raceDate.slice(0, 4) === year ? [year] : [], // the only year with a table of its own
    }));
  }, o);
  const rows = gate.mode === 'on' ? read.rows.filter((r) => !gate.held.has(raceKey(r.id))) : gate.mode === 'off' ? read.rows : [];
  return { ...gate, rows, all: read.rows, meta: read.meta };
}

/** "X נכנס/ה למקום N" in the feed, for a race of the last 30 days that landed in the top 10. */
export async function postChampionCard(db: SupabaseClient, rows: ResultRow[], id: string): Promise<{ place: number | null; posted: boolean }> {
  const mine = rows.find((r) => r.id === id);
  const today = israelToday();
  const place = mine ? placeOf(rows, mine, today) : null;
  let posted = false;
  if (mine && place && place <= TOP && mine.raceDate >= addDaysToDateStr(today, -30)) {
    const until = addDaysToDateStr(today, 3);
    await publishClubPost(db as never, {
      body: `🏅 ${mentionToken(mine.name, mine.athleteId)} ${enteredVerb(mine.gender)} למקום ${place} באלופי המדרגות · ${DISTANCE_LONG[mine.distance]} · ${fmtRaceTime(mine.seconds)}`,
      payload: { kind: 'celebration', celebrationType: 'achievement', honoreeIds: [mine.athleteId], honoreeId: mine.athleteId, date: today, until, champions: { distance: mine.distance, place, resultId: id } },
    }).then(() => { posted = true; }).catch((e) => console.warn('champions post failed', errorCode(e)));
  }
  return { place, posted };
}

/** For the approval route: the card that waited with the result. `resultKeys` as in result_approvals (race:<id>). One card per result, ever. */
export async function postApprovedChampions(db: SupabaseClient, resultKeys: string[]): Promise<void> {
  const gate = await gateChampions(db, await readResults(db));
  if (gate.mode !== 'on') return;
  for (const row of gate.rows.filter((r) => resultKeys.includes(raceKey(r.id)))) {
    const { data, error } = await db.from('feed_items').select('id').eq('payload->champions->>resultId', row.id).limit(1);
    if (!error && !data?.length) await postChampionCard(db, gate.rows, row.id);
  }
}
