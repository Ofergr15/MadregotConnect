import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { getClubRecords } from '@/lib/prs/club-records-store';
import { boardForViewer, marksUnread, readBoardMarks } from '@/lib/prs/only-me-board';
import { PR_BUCKETS } from '@/lib/prs/pr-buckets';
import { israelToday } from '@/lib/utils';
import { bestByMonth, fasterThan, monthAxis, squadMedianSeries, isOnBoard } from '@/lib/records/board';
import { readRoster, myPrivacy, benchmarkBests } from '@/lib/records/server';
import { ownTestApproval } from '@/lib/records/test2000';
import { recordsGate } from '@/lib/records/gate';
import { bestOf, withOverride, type OwnOverride } from '@/lib/records/mine-overrides';
import { internalErrorBody } from '@/lib/api-error';
import { ownBreaks } from '@/lib/result-approval/readers';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

const MONTHS = 13;
/** A personal best this recent gets the "חדש" tile. */
const NEW_DAYS = 21;

/**
 * GET /api/records/progress?distance=5k|10k|hm|fm — "my progress", SELF ONLY.
 *
 * No athlete parameter: the subject is always the verified caller, so nobody can
 * read anyone else's curve here (mayActFor would let staff in; this screen has no
 * staff use, so it doesn't). `squad` is the anonymous MEDIAN of the caller's own
 * squad's running bests per month — never a name or an id — and is only sent when
 * the caller opted in (`squad_compare`, 195). Opted-out squad-mates are left out of
 * the median too. Also carries `mine`: the caller's best per distance for the
 * tab home's tiles (visible to them even when they hide pace).
 * `only_me_everywhere` (off): the squad is counted without runs its runners marked "רק אני"; marks not read = no `squad`.
 */
export async function GET(request: Request) {
  try {
    const { out, caller } = await recordsGate(request);
    if (out) return out;
    if (!caller.athleteId) return NextResponse.json({ error: 'no athlete' }, { status: 404 });
    const distance = new URL(request.url).searchParams.get('distance') || '5k';
    if (!PR_BUCKETS.some((b) => b.key === distance)) return NextResponse.json({ error: 'bad distance' }, { status: 400 });

    const db = createServerClient();
    const today = israelToday();
    const marksRead = readBoardMarks(db, caller);
    const [{ snapshot: whole }, roster, bench, own] = await Promise.all([
      getClubRecords(db, { readOnly: !!caller.viewingAsBy }), readRoster(db, today, { viewer: caller }), benchmarkBests(db),
      // The caller's stated times — the PR table applies them, so the curve must too (lib/records/mine-overrides).
      db.from('athlete_pr_overrides').select('bucket_key, seconds, achieved_on, hidden').eq('athlete_id', caller.athleteId)
        .then(({ data }) => new Map(((data || []) as Array<{ bucket_key: string; seconds: number | null; achieved_on: string | null; hidden: boolean | null }>)
          .map((r) => [r.bucket_key, { bucketKey: r.bucket_key, seconds: r.seconds, achievedOn: r.achieved_on, hidden: !!r.hidden } as OwnOverride])),
        () => new Map<string, OwnOverride>()),
    ]);
    // What the club table leaves out until it is approved is still the runner's own (`club_result_approval`, off = none).
    // After the table: when it is computed again, this list is written with it.
    const waiting = await ownBreaks(db, caller.athleteId);
    const me = roster.find((p) => p.id === caller.athleteId);
    const privacy = myPrivacy(me);
    const marks = await marksRead;
    const breaks = (await boardForViewer(db, whole, marks)).breaks ?? {};
    const mineAt = (key: string) => waiting[key] ?? breaks[key]?.[caller.athleteId!] ?? [];
    const months = monthAxis(today, MONTHS);
    const daysAgo = (d: string) => Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${d.slice(0, 10)}T12:00:00Z`)) / 86400000);

    const mineBreaks = withOverride(mineAt(distance), own.get(distance), today);
    const series = bestByMonth(mineBreaks, months);

    let squad: { median: Array<number | null>; runners: number; fasterThan: { n: number; of: number } | null } | null = null;
    if (privacy.squadCompare && me?.groupIndex && !marksUnread(marks)) {
      const mates = roster.filter((p) => p.id !== me.id && p.groupIndex === me.groupIndex && isOnBoard(p));
      const mateSeries = mates.map((p) => bestByMonth(breaks[distance]?.[p.id] ?? [], months)).filter((s) => s.some((v) => v != null));
      const gain = (s: Array<number | null>) => {
        const first = s.find((v) => v != null); const last = s[s.length - 1];
        return first != null && last != null ? first - last : 0;
      };
      // Compared with others by what is public.
      const compared = waiting[distance] ? bestByMonth(breaks[distance]?.[caller.athleteId] ?? [], months) : series;
      squad = {
        median: squadMedianSeries(mateSeries, months),
        runners: mateSeries.length,
        fasterThan: mateSeries.length ? fasterThan(gain(compared), mateSeries.map(gain)) : null,
      };
    }

    // `club_result_approval` (off): the runner's own 2000 m says whether it waits. No other answer carries this.
    const testApproval = bench.some((x) => x.athleteId === caller.athleteId) ? await ownTestApproval(db, caller.athleteId, { readOnly: !!caller.viewingAsBy }) : undefined;

    const mine = PR_BUCKETS.map((b) => {
      const list = withOverride(mineAt(b.key), own.get(b.key), today);
      const best = bestOf(list);
      return best ? { key: b.key, seconds: best.seconds, date: best.date.slice(0, 10), isNew: daysAgo(best.date) <= NEW_DAYS } : null;
    }).filter(Boolean);
    const b = bench.find((x) => x.athleteId === caller.athleteId);
    if (b) mine.push({ key: 'b2000', seconds: b.seconds, date: b.date ?? '', isNew: !!b.date && daysAgo(b.date) <= NEW_DAYS, ...(testApproval !== undefined ? { approval: testApproval } : {}) });

    return NextResponse.json({
      enabled: true,
      distance,
      months,
      series,
      breaks: mineBreaks.map((x) => ({ date: x.date.slice(0, 10), seconds: x.seconds })),
      squad,
      mine,
      privacy,
    });
  } catch (err: any) {
    console.error('records/progress error:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to build progress'), { status: 500 });
  }
}
