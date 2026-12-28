import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hiddenFromCaller } from '@/lib/athletes/test-accounts';
import {
  computeDistanceBests, filterQualifyingRuns, PR_BUCKETS, UNMEASURED_RUN_TYPES, type RunActivityRow,
} from '@/lib/prs/pr-buckets';
import { attachLapsForPrs } from '@/lib/prs/attach-laps';
import { realBreaks, recordBreaks } from '@/lib/prs/record-history';
import { ALL_BUCKETS, readPrExclusions, type PrExclusions } from '@/lib/prs/exclusions-store';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { athleteHidesPace } from '@/lib/records/pace-privacy';
import { readHiddenStats } from '@/lib/activities/hidden-stats';
import { internalErrorBody } from '@/lib/api-error';
import { runPrivateFromCaller } from '@/lib/feed/private-run';
import { withoutMarked } from '@/lib/feed/only-me';
import { marksUnread, readBoardMarks } from '@/lib/prs/only-me-board';
import { errorCode } from '@/lib/errors/swallowed';
import { readPrOverrides } from '@/lib/prs/overrides-store';
import { publicView, readContext } from '@/lib/result-approval/readers';

export const dynamic = 'force-dynamic';

/**
 * GET /api/athletes/[id]/records/run/[activityId] — the records one run set.
 *
 * The run page's "השיאים בריצה הזו": for each distance this run broke the record at
 * (a break in that record's history, lib/prs/record-history.ts), its time, whether it
 * is still the record, and — so the confirmation can say exactly what removing it
 * does — the record that would stand without it. Plus the distances the athlete
 * already took it out of, so the page can offer to put it back.
 *
 * `only_me_everywhere` (off): a teammate's answer is worked out without the runner's marked runs. Marks not read: `instead` is
 * null and the answer carries `missing: ['marks']`.
 *
 * Gated like /stats (any club member sees a teammate's records); the remove buttons
 * are the owner's, and the write route enforces that on its own.
 */
export interface RunRecord {
  bucket: string;
  seconds: number | null;
  current: boolean;
  /** The record without this run; null when nothing else qualifies. */
  instead: { seconds: number; date: string; activityId: string | null } | null;
  /** Set when the time is withheld because the runner hides pace. */
  paceHidden?: true;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; activityId: string }> },
) {
  try {
    const { id, activityId } = await params;
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    const supabase = createServerClient();
    if ((await hiddenFromCaller(supabase, caller, id))) {
      return NextResponse.json({ error: 'Athlete not found' }, { status: 404 });
    }

    const marksRead = mayActFor(caller, id) ? null : readBoardMarks(supabase, caller, [id]);
    const acts = await fetchAllRows<RunActivityRow>((from, to) =>
      supabase
        .from('athlete_activities')
        .select('id, activity_name, activity_type, start_time, distance, duration')
        .eq('athlete_id', id)
        .order('start_time', { ascending: false })
        .order('id')
        .range(from, to),
    );
    const run = acts.find(a => a.id === activityId);
    if (!run) return NextResponse.json({ error: 'Activity not found' }, { status: 404 });
    // ROLE-AUDIT S2 by id (R21, as #1312 on the activity routes): a run marked "רק אני" is not
    // there for anyone but its runner, staff and the super user — the same 404 as a missing run.
    if (await runPrivateFromCaller(supabase, caller, activityId, id)) {
      return NextResponse.json({ error: 'Activity not found' }, { status: 404 });
    }

    const takenOut = await readPrExclusions(supabase, id);
    const excludedFrom = [...(takenOut.get(activityId) ?? [])]
      .filter(k => k === ALL_BUCKETS || PR_BUCKETS.some(b => b.key === k));
    // A treadmill run never holds a record (pr-buckets.ts), and the page says why.
    const unmeasured = !!run.activity_type && UNMEASURED_RUN_TYPES.includes(run.activity_type);
    if (unmeasured) return NextResponse.json({ unmeasured, records: [], excludedFrom });

    const marks = await marksRead;
    const unread = !!marks && marksUnread(marks);
    const runs = await attachLapsForPrs(supabase, id, filterQualifyingRuns(withoutMarked(acts, marks?.runs?.get(id))));
    // `club_result_approval` (off = null): a teammate is told of public results only.
    const approval = mayActFor(caller, id) ? null : await readContext(supabase, id);
    const excluded = approval ? publicView(approval, id, { runs, excluded: takenOut, overrides: await readPrOverrides(supabase, id) }).excluded : takenOut;
    const bests = computeDistanceBests(runs, { excluded });
    const records: RunRecord[] = [];
    for (const b of PR_BUCKETS) {
      const mine = realBreaks(recordBreaks(runs, b.key, excluded)).find(h => h.activityId === activityId);
      if (!mine) continue;
      // The same calculation with this run taken out of this distance.
      const without: PrExclusions = new Map(excluded);
      without.set(activityId, new Set([...(excluded.get(activityId) ?? []), b.key]));
      const alt = computeDistanceBests(runs, { excluded: without }).find(x => x.key === b.key);
      records.push({
        bucket: b.key,
        seconds: mine.seconds,
        current: bests.find(x => x.key === b.key)?.activityId === activityId,
        instead: !unread && alt?.seconds != null && alt.date ? { seconds: alt.seconds, date: alt.date, activityId: alt.activityId } : null,
      });
    }
    const mate = !mayActFor(caller, id);
    const hidesPaceOn = async (runId: string) => (await readHiddenStats(supabase, runId)).has('pace');
    if (mate) for (const r of records) if (r.instead?.activityId && await hidesPaceOn(r.instead.activityId)) r.instead = null;
    // A teammate of a runner who hides pace gets the distances, never the times
    // (2026-11-23, lib/records/pace-privacy.ts). The same for pace hidden on this run alone. Fails closed.
    if (records.length && mate && (await athleteHidesPace(supabase, id) || await hidesPaceOn(activityId))) {
      return NextResponse.json({
        unmeasured, excludedFrom, paceHidden: true,
        records: records.map((r) => ({ bucket: r.bucket, seconds: null, current: r.current, instead: null, paceHidden: true })),
      });
    }
    return NextResponse.json({ unmeasured, records, excludedFrom, ...(unread && { missing: ['marks'] }) });
  } catch (error: any) {
    console.error('Run records error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed'), { status: 500 });
  }
}
