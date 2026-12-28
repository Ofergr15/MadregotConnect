import { isRunRow } from '@/lib/activities/sport';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller, mayActFor } from '@/lib/auth/self-or-staff';
import { MASKED_STATS, parseHiddenStats, type MaskedStat } from '@/lib/activities/hidden-stats';
import { hiddenFromCaller } from '@/lib/athletes/test-accounts';
import { filterQualifyingRuns, type RunActivityRow } from '@/lib/prs/pr-buckets';
import { applyPrLaps, loadPrLaps } from '@/lib/prs/attach-laps';
import { recordBests } from '@/lib/prs/record-bests';
import { readPrOverrides } from '@/lib/prs/overrides-store';
import { readPrExclusions, excludedRunsByBucket } from '@/lib/prs/exclusions-store';
import { computeRecordHistory, yearBests } from '@/lib/prs/record-history';
import { athleteHidesPace, maskRecordTime } from '@/lib/records/pace-privacy';
import { fetchAllRows } from '@/lib/supabase/paginate';
import {
  buildAllTimeTotals,
  buildYearTotals,
  buildMonthTotals,
  buildKmTable,
  buildRecentRuns,
  computeLikeForLikeTrend,
  pickWeek,
} from '@/lib/athletes/profile-stats';
import { activityWeekOfPlanWeek, israelDateAnchor, israelToday, planWeekStartOf, weekStartOn } from '@/lib/utils';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';
import { planBreakdownFor } from '@/lib/week-story/server';
import { weekTargetRange } from '@/lib/plans/week-target';
import { readWeekStartDay } from '@/lib/athletes/week-pref';
import { weekChoiceOf } from '@/lib/week-choice';
import { buildLast7Report, withWellness } from '@/lib/reports/last-7-days';
import { buildPlanWeek, israelWallNow } from '@/lib/athletes/plan-week';
import { readWellnessNights } from '@/lib/wellness/read';
import { privateActivityIds } from '@/lib/feed/private-run';
import { withoutMarked } from '@/lib/feed/only-me';
import { marksUnread, readBoardMarks } from '@/lib/prs/only-me-board';
import { errorCode } from '@/lib/errors/swallowed';
import { publicView, readContext } from '@/lib/result-approval/readers';

export const dynamic = 'force-dynamic';

// PostgREST's db-max-rows: a feed_items answer this long may have been cut short.
const FEED_PAGE = 1000;

/** GET /api/athletes/[id]/stats?weeks=10&runs=5: one athlete's training for the profile: totals, weeks, recent runs and records. For every member of the club. */
//
// Everything the unified athlete profile needs about someone's training, in ONE
// request: all-time totals, the weekly km table, this week's km, the recent-runs
// list and the distance PRs.
//
// ── WHY THIS ROUTE EXISTS ────────────────────────────────────────────────────
// /api/athletes/summary, /volume-history and /prs already produce these numbers,
// but all three are `mayActFor`-gated — own athlete, staff or super-user — so a
// normal club member gets 403 on every one of them when looking at a teammate.
// The profile is one page with two viewers (you, and anyone else in the club),
// and it cannot have half its cards blank for the second one.
//
// The gate here is `requireMember`: logged in AND belongs to this club. That is
// the same gate the shared weekly program and the leaderboards use, and it is
// the right level for this content — a leaderboard already tells every member
// how far each teammate ran this week. Nothing owner-only is exposed: no email,
// no auth-provider state, no onboarding status. Compare /public, which is
// careful about exactly that.
//
// Three round trips per page (this, /public, /connections) rather than the six
// the owner's screens currently make, which is deliberate — per-page API
// fan-out is a live performance problem in this app.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;

    const supabase = createServerClient();
    const { searchParams } = new URL(request.url);
    const weeks = Math.min(Math.max(Number(searchParams.get('weeks')) || 10, 1), 52);
    const runLimit = Math.min(Math.max(Number(searchParams.get('runs')) || 5, 1), 30);


    // ONE read. Everything below is derived from the same set of activities, so
    // the totals, the weekly table, the trend badge and the PR grid cannot
    // disagree with each other — and there is no second table whose week anchor
    // could drift from this one's (see buildKmTable for the snapshots that did).
    //
    // Paged, because "one read" used to mean one REQUEST and PostgREST caps a
    // request at 1000 rows without complaining. That silently made this the
    // athlete's most recent thousand activities: the PR grid missed older bests
    // and `buildAllTimeTotals` was not all-time at all — on the club's heaviest
    // athlete it reported 8,749 km of a real 33,062. See lib/supabase/paginate.ts.
    //
    // Newest-first is load-bearing here (`buildRecentRuns` slices the head of this
    // array), so the sort stays and `id` is appended only as a unique tiebreak to
    // make the page boundaries deterministic.
    //
    // Every read below needs only the athlete id, so they all go out at once: they
    // used to run one after another, six function↔DB round trips (~225 ms each to
    // Tokyo) before the profile had a number to show (lab 2026-10-17: 1.45 s → one
    // round). The pending check is in the same round and is decided before
    // anything is returned; the extra reads for an athlete the caller may not see
    // are discarded unread.
    // `?as=member` (settings rev 3, "how members see me"): the owner previews the page as a
    // teammate gets it — no owner-only reads — so the preview is the server's projection.
    const self = caller.athleteId === id && new URL(request.url).searchParams.get('as') !== 'member';
    // The plan line and the pace-hiding switch need only the id too (task 309: they ran
    // after this round, one round trip each). Both settle without rejecting.
    // The plan week the member is IN, by the one rule השבוע uses (Q-208/Q-220): it rolls to next
    // week at Saturday 20:00 Israel (`getDisplayWeekStart`), so after that the profile's plan km
    // and /api/dashboard/weekly name the same week. Drafts only for a staff reader, as there —
    // and not in the owner's `?as=member` preview, which is the member's projection.
    // With `week=plan` the plan does NOT roll: the km beside it are this Sunday's until midnight, so
    // the next week's plan on Saturday evening would read "60 of 40" (planWeekStartOf, Israel's date).
    const choice = weekChoiceOf(request);
    const planWeekStart = choice.plan ? planWeekStartOf() : getDisplayWeekStart(new Date());
    const planReaderIsStaff = (!!caller.isStaff || !!caller.isSuperUser) && searchParams.get('as') !== 'member';
    const planRead = planBreakdownFor(supabase as never, id, planWeekStart, { isStaff: planReaderIsStaff }).catch(() => null);
    const maskedEarly = searchParams.get('as') === 'member' || !mayActFor(caller, id);
    const hidesPaceRead = maskedEarly ? athleteHidesPace(supabase, id) : Promise.resolve(false);
    hidesPaceRead.catch(() => {});
    const marksRead = maskedEarly ? readBoardMarks(supabase, {}, [id]) : null; // `only_me_everywhere` (off); never rejects
    // `club_result_approval` (off = null): a teammate gets the public results only. Never rejects.
    const approvalRead = maskedEarly ? readContext(supabase, id) : null;
    const reads = Promise.all([
      hiddenFromCaller(supabase, caller, id),
      fetchAllRows<RunActivityRow>((from, to) =>
      supabase
        .from('athlete_activities')
        // elevation_gain and calories ride along for the seven-day report's optional
        // metrics; nothing else on this payload reads them, and they cost no request.
        // The count on page 0 sizes the walk: exactly the pages that exist, not eight
        // look-ahead reads behind every full page (Sentry WEB-6, paginate.ts).
        .select('id, activity_name, activity_type, start_time, distance, duration, elevation_gain, calories', from === 0 ? { count: 'exact' } : undefined)
        .eq('athlete_id', id)
        .order('start_time', { ascending: false })
        .order('id')
        .range(from, to),
      ),
      readWeekStartDay(supabase, id),
      loadPrLaps(supabase, id),
      readPrOverrides(supabase, id),
      readPrExclusions(supabase, id),
      !caller.viewingAsBy && self ? readWellnessNights(supabase, id) : Promise.resolve(null),
    ]);
    // A runner the club hasn't approved yet: their PRs and runs are theirs and
    // staff's to see, nobody else's (#77).
    const [pending, allActs, ownStartDay, prLaps, prOverrides, prExclusions, wellness] = await reads;
    // `?week=plan` (the academy's screens, 2026-10-19): the plan's Sunday→Saturday week, so
    // the ten weeks agree with the week card above them (buildPlanWeek). The runner's own
    // profile leaves it off and keeps their own week setting.
    const startDay: typeof ownStartDay = choice.plan ? choice.startDay : ownStartDay;
    if (pending) return NextResponse.json({ error: 'Athlete not found' }, { status: 404 });
    // Runs only (lib/activities/sport.ts): every table, record and recent-runs row below is built from these.
    const acts = allActs.filter(isRunRow);

    // Israel's calendar day, not the server's UTC one: between midnight and
    // 03:00 Israel time a raw `new Date()` still reads as yesterday, which on a
    // Sunday puts "this week" a whole week behind.
    const anchor = israelDateAnchor();
    // THIS athlete's week, not the viewer's — see readWeekStartDay. Everything
    // weekly on the payload is cut with it so the chart, the "this week" tile and
    // the trend badge on one profile can't be measuring three different windows.
    const currentWeekStart = weekStartOn(anchor, startDay);

    // b23 profile "plan line": what the plan asks of THIS clock week. The plan week is
    // Sunday-anchored (getDisplayWeekStart, rolled at Saturday 20:00), the km beside it is the Monday activity week
    // inside it (activityWeekOfPlanWeek) — CLAUDE.md "two anchors"; with `week=plan` both are this
    // Sunday's week, with no roll. Prescribed sessions,
    // short end (weekTargetRange.min); null with no plan, never 0.
    const planBreakdown = await planRead;
    const planTarget = planBreakdown ? weekTargetRange({ ...planBreakdown, hasPlan: true }) : null;

    const weekTable = buildKmTable(acts, { limit: weeks, currentWeekStart, startDay });
    const planWeekBuilt = buildPlanWeek(acts, israelWallNow());

    // Laps are pulled separately and only for the runs long enough to hold a PR
    // segment — see attach-laps.ts for why they don't ride along with the select
    // above, which everything else on this payload is built from.
    // `only_me_everywhere`: a teammate's records, their history, the year's bests and the runs taken out are worked out without
    // the runs marked "רק אני" and their copies. Marks not read: only the stated times, and `missing` says so.
    const marks = await marksRead;
    const recordsUnread = !!marks && marksUnread(marks);
    const recordActs = recordsUnread ? [] : withoutMarked(acts, marks?.runs?.get(id));
    const prRuns = applyPrLaps(filterQualifyingRuns(recordActs), prLaps);
    // Anything this athlete has corrected by hand. Read here as well as in
    // /api/athletes/prs because both routes render the same tiles on the same
    // screen, and a correction visible on one but not the other would be a worse
    // bug than the wrong number it fixed. Absent table (104 not pasted yet) reads
    // as "no corrections" — see overrides-store.ts.
    // And the runs they took out of their records (migration 146): out of the record,
    // its history, this year's best — the same run everywhere, or it reappears.
    const approval = await approvalRead;
    const shown = approval ? publicView(approval, id, { runs: prRuns, excluded: prExclusions, overrides: prOverrides }) : { excluded: prExclusions, overrides: prOverrides };
    const prs = recordBests(prRuns, { excluded: shown.excluded, overrides: shown.overrides });
    // Each record's history, off the same runs and the same per-run arithmetic, so
    // its last break IS the record above. A bucket the athlete took down (hidden)
    // keeps no history either: hiding a record that the timeline still drew would
    // not have hidden it. See lib/prs/record-history.ts.
    const prYear = israelToday().slice(0, 4);

    // Pace / calories the runner hid in the share sheet (feed_items.payload.hiddenFields)
    // are withheld from anyone who is not the runner and not staff — and from the owner's
    // own `?as=member` preview (lib/activities/hidden-stats.ts). One batched read over the
    // runs this payload exposes per-run: the recent-runs list and the seven-day window.
    // A failed read hides every masked stat on all of them: "could not tell" never publishes.
    const masked = maskedEarly;
    // ROLE-AUDIT S2 on the profile (R21): a run its author marked "רק אני" is not LISTED to a
    // teammate (nor in the owner's own ?as=member preview): out of the recent runs, the plan
    // week's and the seven days' run rows, and the record history; a record it holds keeps its
    // time but loses the run's id and name. Rows only: every km / run / time total is unchanged
    // (owner decision pending, R21 PROFILE-PACK P1). A failed read lists the runs as before
    // (lib/feed/private-run: a feed_items hiccup must not empty a profile); the hidden stats
    // keep their own fail-closed mask below.
    const recentWide = buildRecentRuns(marks ? recordActs : acts, runLimit + 10);
    const planWeekAll = planWeekBuilt;
    const last7All = buildLast7Report(acts, israelToday());
    const historyAll = computeRecordHistory(prRuns, shown.excluded);
    let privateIds = new Set<string>();
    if (masked) {
      const ids = [...new Set([
        ...recentWide.map((r) => r.id),
        ...last7All.days.flatMap((d) => d.activities.map((a) => a.id)),
        ...[...planWeekAll.dayRuns, ...planWeekAll.lastDayRuns].flat().map((r) => r.id),
        ...prs.map((p) => p.activityId),
        ...Object.values(historyAll).flat().map((h) => h.activityId),
      ].filter((x): x is string => !!x))];
      const chunks: string[][] = [];
      for (let i = 0; i < ids.length; i += 150) chunks.push(ids.slice(i, i + 150));
      const sets = await Promise.all(chunks.map((c) => privateActivityIds(supabase, c)));
      privateIds = new Set(sets.flatMap((x) => [...x]));
    }
    // `only_me_everywhere`: a second copy of a marked run is not listed either. Marks not read: no run is, and `missing` says so.
    if (marks) {
      const open = new Set(recordActs.map((a) => a.id));
      for (const a of acts) if (a.id && !open.has(a.id)) privateIds.add(a.id);
    }
    const isPrivate = (rid: string | null | undefined) => !!rid && privateIds.has(rid);
    const recentRaw = recentWide.filter((r) => !isPrivate(r.id)).slice(0, runLimit);
    const last7Raw = privateIds.size
      ? { ...last7All, days: last7All.days.map((d) => ({ ...d, activities: d.activities.filter((a) => !isPrivate(a.id)) })) }
      : last7All;
    const planWeekRaw = privateIds.size
      ? (() => {
          const drop = (list: typeof planWeekAll.dayRuns) => list.map((day) => day.filter((r) => !isPrivate(r.id)));
          return { ...planWeekAll, dayRuns: drop(planWeekAll.dayRuns), lastDayRuns: drop(planWeekAll.lastDayRuns) };
        })()
      : planWeekAll;
    const hiddenById = new Map<string, Set<MaskedStat>>();
    // The runs on the weekly cards. The records' own runs are read with them and touch only the records.
    let cardIds: string[] = [];
    if (masked) {
      // Every run whose time reaches this payload in any form: the recent list, the seven
      // days, the weekly table's window (its pace column) and the plan week's day runs —
      // a run hidden on one card must not have its pace derivable from another (Q24-2).
      const tableFrom = weekTable[0]?.weekStart ?? '';
      cardIds = [...new Set([
        ...recentRaw.map((r) => r.id),
        ...last7Raw.days.flatMap((d) => d.activities.map((a) => a.id)),
        ...acts.filter((a) => a.start_time.slice(0, 10) >= tableFrom).map((a) => a.id),
        ...[...planWeekRaw.dayRuns, ...planWeekRaw.lastDayRuns].flat().map((r) => r.id),
      ].filter((x): x is string => !!x))];
      const ids = [...new Set([
        ...cardIds,
        ...prs.map((p) => p.activityId),
        ...Object.values(historyAll).flat().map((h) => h.activityId),
        ...prRuns.filter((r) => r.start_time.slice(0, 4) === prYear).map((r) => r.id),
      ].filter((x): x is string => !!x))];
      if (ids.length) {
        const all = () => { for (const i of ids) hiddenById.set(i, new Set(MASKED_STATS)); };
        const keep = new Set(ids);
        const take = (data: unknown) => {
          for (const f of (data || []) as Array<{ activity_id: string; payload?: { hiddenFields?: unknown } | null }>) {
            if (!keep.has(f.activity_id)) continue;
            const h = parseHiddenStats(f.payload?.hiddenFields);
            if (h.size) hiddenById.set(f.activity_id, h);
          }
        };
        try {
          // ONE read, whatever the window (Sentry WEB-6): the feed items of THIS athlete's runs
          // from the earliest one exposed on — the runs' own athlete, through the activity, so
          // it is exactly the `.in('activity_id', ids)` it replaces, which went out in chunks
          // of 150 ids (the ids ride the URL) and grew with ?weeks and ?runs. Only items with
          // a payload can hide anything. A full page could be cut short (db-max-rows), so
          // then it is the chunked read again rather than a guess.
          const since = acts.reduce((m, a) => (keep.has(a.id as string) && a.start_time < m ? a.start_time : m), '9999');
          const one = await supabase.from('feed_items')
            .select('activity_id, payload, athlete_activities!inner(athlete_id)')
            .eq('athlete_activities.athlete_id', id)
            .gte('athlete_activities.start_time', since)
            .not('payload', 'is', null)
            .limit(FEED_PAGE);
          if (one.error) all();
          else if ((one.data || []).length < FEED_PAGE) take(one.data);
          else {
            const chunks: string[][] = [];
            for (let i = 0; i < ids.length; i += 150) chunks.push(ids.slice(i, i + 150));
            const results = await Promise.all(chunks.map((c) => supabase.from('feed_items').select('activity_id, payload').in('activity_id', c).then((r) => r)));
            if (results.some((r) => r.error)) all();
            else for (const { data } of results) take(data);
          }
        } catch { all(); }
      }
    }
    const isHidden = (rid: string | null | undefined, k: MaskedStat) => !!rid && !!hiddenById.get(rid)?.has(k);
    // Hidden pace (#77 rule, Q24-2): the pace must not be derivable either, so the run's
    // time goes too (km ÷ time IS the pace), and it drops out of every pace aggregate.
    // Its km stays in every km total.
    const paceHidden = (rid: string | null | undefined) => masked && isHidden(rid, 'pace');
    const anyPaceHidden = cardIds.some(paceHidden);
    const recentRuns = recentRaw.map((r) =>
      paceHidden(r.id) ? { ...r, paceSecPerKm: null, durationSec: null, paceHidden: true } : r,
    );
    const paceActs = anyPaceHidden ? acts.filter((a) => !paceHidden(a.id)) : acts;
    const weeksOut = anyPaceHidden
      ? (() => {
          const visible = buildKmTable(paceActs, { limit: weeks, currentWeekStart, startDay });
          return weekTable.map((w, i) => ({ ...w, paceSecPerKm: visible[i]?.paceSecPerKm ?? null }));
        })()
      : weekTable;
    const planWeekOut = anyPaceHidden
      ? (() => {
          const strip = (list: typeof planWeekRaw.dayRuns) =>
            list.map((day) => day.map((r) => (paceHidden(r.id) ? { ...r, seconds: null, paceHidden: true } : r)));
          const dayRuns = strip(planWeekRaw.dayRuns);
          const seconds = dayRuns.flat().reduce((t, r) => t + (r.seconds ?? 0), 0);
          return { ...planWeekRaw, dayRuns, lastDayRuns: strip(planWeekRaw.lastDayRuns), seconds };
        })()
      : planWeekRaw;
    const caloriesHidden = cardIds.some((i) => isHidden(i, 'calories'));
    const reportActs = caloriesHidden
      ? acts.map((a) => (isHidden(a.id, 'calories') ? { ...a, calories: null } : a))
      : acts;
    let last7Base = caloriesHidden || anyPaceHidden ? buildLast7Report(reportActs, israelToday()) : last7Raw;
    if (anyPaceHidden) {
      // Time and pace from the visible runs only; km, runs and the rest from all of them.
      const visible = buildLast7Report(reportActs.filter((a) => !paceHidden(a.id)), israelToday());
      last7Base = {
        ...last7Base,
        seconds: visible.seconds,
        paceSeconds: visible.paceSeconds,
        days: last7Base.days.map((d, i) => {
          const hid = d.activities.some((a) => paceHidden(a.id));
          return hid ? { ...d, seconds: visible.days[i].seconds, paceHidden: true } : d;
        }),
      };
    }
    const last7Out = {
      ...last7Base,
      // Rebuilt above for a masked stat, so the private run rows come out here too (S2, R21).
      ...(privateIds.size ? { days: last7Base.days.map((d) => ({ ...d, activities: d.activities.filter((a) => !isPrivate(a.id)) })) } : {}),
      ...(caloriesHidden ? { caloriesHidden: true } : {}),
      ...(anyPaceHidden ? { paceHidden: true } : {}),
    };
    const prHistory = Object.fromEntries(
      prs.map((p) => [p.key, p.seconds == null || paceHidden(p.activityId) ? [] : (historyAll[p.key] || []).filter((h) => !isPrivate(h.activityId) && !paceHidden(h.activityId))]),
    );
    // Pace hidden on the run that holds a record: the record goes as it does for a runner who hides pace everywhere.
    const prsListed = prs.map((p) => (paceHidden(p.activityId) ? maskRecordTime(p) : isPrivate(p.activityId) ? { ...p, activityId: null, activityName: null } : p));
    // A runner who hides pace (default_hidden_fields ∋ 'pace') hides their record times
    // from teammates and from their own `?as=member` preview: a record is pace at a
    // coarser grain (2026-11-23). Fails closed — lib/records/pace-privacy.ts.
    const recordsHidden = masked && await hidesPaceRead;
    const prYearBests = yearBests(prRuns.filter((r) => !paceHidden(r.id)), prYear, shown.excluded);

    return NextResponse.json({
      ...buildAllTimeTotals(acts),
      // Israel's calendar year, from the same anchor the weekly cut uses, so the
      // count row turns over at local midnight on 1 January, not UTC's.
      ...buildYearTotals(acts, Number(israelToday().slice(0, 4))),
      // This calendar month so far — the second tile beside the ten-week chart (#103).
      ...buildMonthTotals(acts, israelToday()),
      currentWeekStart,
      // Echoed so the screen can SAY which week it drew. A total the reader can't
      // reconcile is the original complaint; two legal windows with no label on
      // either would just move it.
      weekStartDay: startDay,
      ...choice.echo,
      thisWeek: pickWeek(weeksOut, currentWeekStart),
      // This week so far against the same slice of last week — not against last
      // week's total, which reads as a collapse every Monday.
      weekTrendPct: computeLikeForLikeTrend(acts, anchor, startDay),
      weeks: weeksOut,
      // "השבוע שלי": the plan week (Sunday) by day, last week to this same minute, and
      // ten such weeks — one window for the whole card (lib/athletes/plan-week.ts).
      planWeek: planWeekOut,
      // The band's two ends (weekTargetRange): `planKm` the prescribed short end, `planKmMax` the
      // long end with the offered sessions — the same pair as /api/dashboard/weekly `weekTarget`.
      planKm: planTarget ? planTarget.min : null,
      planKmMax: planTarget ? planTarget.max : null,
      planKmWeek: { planWeekStart, activityWeekStart: choice.plan ? planWeekStart : activityWeekOfPlanWeek(planWeekStart) },
      // Last night's sleep and resting HR, for the home's strip — the athlete's own only
      // (health data, #69), and only a night the watch actually reported (today's date).
      lastNight: (() => {
        if (caller.athleteId !== id) return null;
        const n = (wellness ?? []).find((w) => w.date === israelToday() && (w.sleep_seconds || w.resting_hr));
        return n ? { sleepSeconds: n.sleep_seconds ?? null, restingHr: n.resting_hr ?? null } : null;
      })(),
      // The rolling seven days behind the profile card and the Saturday 18:00
      // push. Folded from the SAME `acts` this payload is already built from, so
      // it needs no request of its own and cannot disagree with the week table
      // beside it about a run. See lib/reports/last-7-days.ts for why the window
      // rolls instead of following the Mon–Sun activity week.
      // Sleep and resting HR are health data: folded in for the athlete's own
      // profile only, never for a teammate or a coach browsing it (#69).
      last7: self
        ? withWellness(last7Out, wellness ?? [])
        : last7Out,
      recentRuns,
      // Same bucket math as /api/athletes/prs and the badge award engine, so a
      // PR shown here is the one a "first 10K" badge fired on.
      prs: recordsHidden ? prsListed.map(maskRecordTime) : prsListed,
      prHistory: recordsHidden ? Object.fromEntries(prs.map((p) => [p.key, []])) : prHistory,
      ...(recordsHidden ? { prsPaceHidden: true } : {}),
      // "This year: 37:55" beside an older record, cut on Israel's calendar year.
      prYear,
      prYearBests: recordsHidden ? Object.fromEntries(Object.keys(prYearBests).map((k) => [k, null])) : prYearBests,
      // The runs taken out, per distance, so the record screen can put them back.
      prExcluded: recordsHidden ? {} : excludedRunsByBucket(recordActs, prExclusions),
      ...(recordsUnread && { missing: ['marks'] }),
    });
  } catch (error) {
    console.error('Failed to fetch athlete profile stats:', errorCode(error));
    return NextResponse.json({ error: 'Failed to fetch athlete profile stats' }, { status: 500 });
  }
}
