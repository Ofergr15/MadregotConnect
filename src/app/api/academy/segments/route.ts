import { NextResponse } from 'next/server';
import { youthHidesTarget } from '@/lib/youth/world';
import { withServerTiming } from '@/lib/perf/server-timing';
import { createServerClient } from '@/lib/supabase/server';
import { persistRefreshedGarminTokens } from '@/lib/garmin/persist-tokens';
import { COACH_ID } from '@/lib/constants';
import { GarminClient } from '@/lib/garmin/client';
import type { GarminAuth } from '@/lib/garmin/types';
import { activityLocalDateStr, planWeekStartOf } from '@/lib/utils';
import { ParsedWorkout } from '@/lib/ai/types';
import { paceBandTolerancesFor } from '@/lib/pace-band/server';
import { loadAcademySettings } from '@/lib/academy/settings-server';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { academyTraineesNotYours } from '@/lib/academy/pairing-server';
import { isPendingAthlete, seesPending } from '@/lib/auth/pending-athletes';
import { isTestAccount } from '@/lib/athletes/test-accounts';
import { readHiddenStats } from '@/lib/activities/hidden-stats';
import { assessWorkout, buildPlannedWorkout } from '@/lib/academy/adherence';
import {
  flattenPlannedSteps,
  matchLapsToSteps,
  buildPlannedBands,
  findPlannedEfforts,
  isContinuousPlan,
} from '@/lib/academy/segments';
import { stepLaps } from '@/lib/plan-execution/resolve';
import { blocksOnMain, lapsTogether, loadPieces, piecesSince, together, togetherFacts } from '@/lib/plan-execution/pieces';
import { isSatellite, type RunRow } from '@/lib/plan-execution/satellite';
import { dayLateSince, lateGrades } from '@/lib/plan-execution/day-late';
import { resolveDominantPace } from '@/lib/plan-execution/dominant-pace';
import { mainPartsOf } from '@/lib/plan-execution/main-parts';
import { scoreRules, scoreRun } from '@/lib/plan-execution/score-rules';
import { gradePlanBlocks, traceFromLaps, traceFromStream } from '@/lib/academy/execution';
import { gradeWatchSteps } from '@/lib/academy/watch-steps';
import { loadActivityStream } from '@/lib/garmin/stream-store';
import { lapsWorthStoring, narrowLaps, normalizeStoredLaps, type StoredLap } from '@/lib/garmin/laps';
import { narrowExecutedWorkout, type ExecutedWorkout } from '@/lib/garmin/executed-workout';
import { loadAttendedLanes, loadPackLanes } from '@/lib/groups/pack-history';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { isEitherOfTwo } from '@/lib/plans/run-workout';
import { loadNoClubWeek, planRowsOrThrow } from '@/lib/plans/club-week';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { PR_RUN_TYPES } from '@/lib/prs/pr-buckets';
import type { Lane } from '@/lib/academy/group-lane';
import { laneWeek, raceKey, staffRaces } from '@/lib/plans/race-days';
import { pickPlanned, resolveRanLane, retargetToLane, type RanLane } from '@/lib/plan-execution/ran-lane';
import { keptRecordings, readCopyMatches, readRunMatch, saveResolvedLane } from '@/lib/plan-execution/run-match';
import { readSession, withWorkRan, workRan } from '@/lib/plan-execution/session-laps';

/** The athlete_activities columns this route selects (`executed_workout` only on the first try). */
interface SegmentActRow {
  id: string;
  /** Not selected; isSatellite only compares it when both rows carry it. */
  athlete_id?: string;
  garmin_activity_id: number | null;
  garmin_workout_id: number | null;
  start_time: string;
  distance: number | null;
  duration: number | null;
  moving_duration: number | null;
  average_pace: number | null;
  activity_type: string | null;
  laps: unknown;
  executed_workout?: unknown;
}
import { internalErrorBody } from '@/lib/api-error';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * GET /api/academy/segments?athleteId=&date=YYYY-MM-DD
 *
 * Three modes over one plan lookup, because resolving WHICH plan and which pace
 * lane an athlete is graded against is the part that must not drift:
 *   (default)   per-segment planned-vs-actual verdicts, from that day's laps
 *   ?bands=1    the day's planned pace bands, for the chart overlay
 *   ?verdict=1  did this run match the plan — whole-run metrics + the effort check
 *
 * `bands` and `verdict` may be asked for together and answer in one response.
 * `?activityId=` pins which of the day's runs to grade; without it the one
 * closest to planned distance is used, matching the adherence engine.
 */
async function handleGET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    let athleteId = searchParams.get('athleteId');
    let date = searchParams.get('date');
    // A run opened from the feed knows only its id. Rather than make the detail page
    // wait for the details response to name the athlete and the day (lab
    // 2026-10-17: the plan overlay a whole round trip late), the run names them here:
    // the same row and the same local-date rule the page used to apply itself.
    // Every check below then runs on that athlete exactly as if they'd been passed.
    let byActivity = searchParams.get('activityId');
    // Named by the run: the run's details answer 404 for a pending runner (#77), and
    // the page then never asked for this. Same rule here, decided once the caller
    // is known; the read itself overlaps the session check.
    let pendingRead: Promise<boolean> | null = null;
    // Only with a credential: an anonymous request must still cost no query before its 401.
    if ((!athleteId || !date) && byActivity && /^[0-9a-f-]{36}$/i.test(byActivity) && request.headers.get('authorization')) {
      const db = createServerClient();
      const { data: run } = await db
        .from('athlete_activities').select('athlete_id, start_time').eq('id', byActivity).maybeSingle();
      if (run?.athlete_id && run.start_time) {
        athleteId = athleteId || (run.athlete_id as string);
        date = date || activityLocalDateStr(run.start_time as string);
        pendingRead = isPendingAthlete(db, run.athlete_id as string);
        pendingRead.catch(() => {});
      }
    }
    if (!athleteId || !date) {
      return NextResponse.json({ error: 'athleteId and date are required' }, { status: 400 });
    }
    const wantsBands = !!searchParams.get('bands');
    const wantsVerdict = !!searchParams.get('verdict');

    // Two trust levels behind one route.
    //
    // `bands` returns only the day's PLANNED paces — club training content, and
    // the feed requests it for whoever's activity is being expanded, so any
    // member may.
    //
    // `verdict` is self-or-staff. It briefly wasn't: labelling a comparison the
    // chart already draws looked like no new class of data, and trimming the
    // per-rep paces looked like enough. But the verdict now carries an accuracy
    // PERCENTAGE, which is a different object from a band on a chart — it is a
    // score on a named person, legible at a glance and comparable between
    // teammates, and the spec for it was "the ring appears only on that person's
    // own workouts; staff see everything". A member reading a stranger's ring is
    // exactly what that rules out.
    //
    // Enforced by OMISSION, not refusal, and the difference matters: the activity
    // detail asks for the bands and the verdict in one request, so answering 403
    // to a member expanding a teammate's card would take the chart overlay down
    // with the score they weren't allowed to see. `verdict: null` is a state this
    // caller already renders — it's what a day with no plan returns.
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (pendingRead && !seesPending(caller, athleteId) && (await Promise.all([pendingRead, isTestAccount(createServerClient(), athleteId)])).some(Boolean)) {
      return NextResponse.json({ error: 'Activity not found' }, { status: 404 });
    }
    // ROLE-AUDIT S3: staff may read a club athlete's verdict, but an academy trainee's verdict and
    // per-rep readout are their coaches' and the manager's only (lib/academy/pairing-server). Any
    // other coach is treated like a teammate: bands only, by omission.
    const mayReadVerdict = mayActFor(caller, athleteId)
      && (caller.athleteId === athleteId || !(await academyTraineesNotYours(caller, [athleteId])).length);
    // Y6: a U21 youth's plan/run is not there for an adult (and another athlete's not there for a youth).
    if (!mayReadVerdict && (await youthHidesTarget(createServerClient(), caller, athleteId))) {
      return NextResponse.json({ error: 'Activity not found' }, { status: 404 });
    }
    // The per-segment default mode is every rep this person ran: self-or-staff,
    // and here there is nothing left to answer with, so it stays a refusal.
    if (!wantsBands && !wantsVerdict && !mayReadVerdict) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
    const emitVerdict = wantsVerdict && mayReadVerdict;
    // The runner hid pace on the run on screen (share sheet, feed_items.payload.hiddenFields):
    // a teammate gets no bands either — the target band beside the run is the pace frame the
    // feed card hides with it (lib/feed/project.ts maskHiddenStats drops planVerdict too).
    // Same rule as details/stream/analysis: the runner and staff are never masked, and a failed
    // read fails closed (lib/activities/hidden-stats). Only a request that names its run asks.
    const namedRun = searchParams.get('activityId');
    if (!mayReadVerdict && namedRun && (await readHiddenStats(createServerClient(), namedRun)).has('pace')) {
      return NextResponse.json({
        ...(wantsBands ? { bands: null } : {}),
        ...(wantsVerdict ? { verdict: null } : {}),
        paceHidden: true,
      });
    }

    const supabase = createServerClient();
    const rules = (await scoreRules(supabase))(date.slice(0, 10));
    // Under `score_one_truth` a failed read fails the request, as the packs and the match do: never another score, and no lane written.
    const sure = { orThrow: !!rules.oneTruth };
    // `score_one_truth`: a copy the grids drop has the score of the recording they keep (plan-execution/run-match.ts).
    if (byActivity && rules.oneTruth) byActivity = (await keptRecordings(supabase, [{ id: byActivity, athlete_id: athleteId, start_time: `${date.slice(0, 10)}T12:00:00Z` }], sure)).get(byActivity) ?? byActivity;
    const runId = byActivity;
    // Saturday's workout done on Sunday is of the week before (plan-execution/day-late.ts).
    const saturday = byActivity ? (await lateGrades(supabase, await dayLateSince(supabase), [{ id: byActivity, athlete_id: athleteId, start_time: `${date}T12:00:00Z` }])).get(byActivity) : undefined;
    const weekStart = saturday?.week ?? planWeekStartOf(date);
    const dayOfWeek = new Date(`${date}T12:00:00Z`).getUTCDay();
    // The tolerances aren't needed until the grading below, so they load alongside
    // the lane and the plan instead of in front of them (lab 2026-10-17: one
    // function↔DB round trip off every activity detail).
    // With `pace_band_setting` on, the pace part is this runner's band (lib/pace-band) — and the
    // `tolerances` this route returns carry it, which is what the app draws the band with.
    const gradedAthlete = athleteId;
    const settingsPromise = loadAcademySettings(sure)
      .then(async (st) => ({ ...st, tolerances: (await paceBandTolerancesFor(supabase, st.tolerances, [gradedAthlete], undefined, sure))(gradedAthlete) }));
    settingsPromise.catch(() => {});

    // Which of the three pace lanes this athlete runs. It has to be resolved
    // before any plan is read: grading a group-3 athlete's laps against group 1's
    // paces is exactly the false "slower than target" verdict that the adherence
    // engine stopped producing, and this route was still doing it — it took
    // whichever group bucket appeared first in the blob, which is always group 1.
    // Started here and awaited after the plan read below, so its two round trips
    // overlap that one instead of adding to the response time.
    // The pack on THAT day — a member who moved since is graded as they ran (145).
    // Also the pack at the plan week's start: what the watch was pushed for (ran-lane.ts).
    // Packs that can't be read fail the request below: another pack's bands and verdict are worse than none.
    const lanePromise = loadPackLanes(supabase, [athleteId]);
    lanePromise.catch(() => {});
    // The run's stored plan match, when the page names the run: which plan slot it was
    // attributed to (a run that did tomorrow's session today is graded against
    // tomorrow's), and the pack the runner said they ran with. Null before 221.
    const sinceRead = emitVerdict || !wantsBands ? piecesSince(supabase, sure) : Promise.resolve(null);
    const matchRead = runId ? readRunMatch(supabase, runId) : Promise.resolve(null);
    // With none of its own: the one on its dropped copy, as the grids count it (run-match.ts).
    const runDay = `${date.slice(0, 10)}T12:00:00Z`;
    const copyMatchRead = matchRead.then(async (own) => (own || !runId ? null
      : (await readCopyMatches(supabase, [{ id: runId, athlete_id: gradedAthlete, start_time: runDay }], sure)).get(runId) ?? null));
    matchRead.catch(() => {});
    copyMatchRead.catch(() => {});
    sinceRead.catch(() => {});

    // 1) Planned workout for that day — the athlete's individual plan wins (newest,
    //    tolerating duplicates), else the coach-wide shared plan (athlete_id NULL).
    //    Published weeks only: a `draft` is the coach mid-edit, and neither the
    //    chart's target band nor a verdict should come from a week nobody was asked
    //    to run. Same filter matchAthleteActivities attributes runs with.
    let workouts: ParsedWorkout[] = [];
    // The club-wide week is asked for ALONGSIDE the athlete's own instead of only
    // after it came back empty: same rows, same precedence below (own plan wins),
    // one round trip instead of two for the 25 athletes who have no individual plan.
    const sharedRead = Promise.resolve(supabase
      .from('weekly_plans').select('parsed_workouts, created_at')
      .eq('coach_id', COACH_ID).eq('week_start_date', weekStart)
      .is('athlete_id', null)
      .in('status', PLAN_STATUSES)
      .order('created_at', { ascending: false }));
    // The day's activities only matter to a verdict this caller may read — the same
    // condition that stops a bands-only request below before it reads them. Started
    // now so it overlaps the plan reads; still only awaited after a plan is found.
    const activityColumnsEarly =
      'id, garmin_activity_id, garmin_workout_id, start_time, distance, duration,'
      + ' moving_duration, average_pace, activity_type, laps';
    const actsRead = emitVerdict
      ? Promise.resolve(supabase.from('athlete_activities').select(`${activityColumnsEarly}, executed_workout`)
        .eq('athlete_id', athleteId).gte('start_time', `${date}T00:00:00Z`).lte('start_time', `${date}T23:59:59Z`))
      : null;
    // Whether the club's week is this runner's at all (an academy trainee with no pack, a youth: it is not).
    const noClubRead = loadNoClubWeek(supabase, [athleteId], sure);
    noClubRead.catch(() => {});
    sharedRead.catch(() => {});
    actsRead?.catch(() => {});
    // The runner's own rows with the drafts, for a race that staff wrote is always one (plans/race-days.ts). Every other draft is dropped below.
    const indiv = await supabase
      .from('weekly_plans').select('week_start_date, athlete_id, status, parsed_workouts, created_at')
      .eq('week_start_date', weekStart).eq('athlete_id', athleteId)
      .order('created_at', { ascending: false });
    // laneWorkouts reads either stored shape: the pre-split group buckets of
    // older rows, or a unified plan, which it runs through splitIntoGroups so
    // "3:20 (3:30) ((3:40))" resolves down to the one pace this athlete was
    // actually asked to run. An individual plan goes through it too — it's
    // single-lane, so a plain plan comes back untouched, and one that does carry
    // bracket notation resolves to this athlete's lane rather than the fastest.
    const laneOn = await lanePromise;
    const assignedLane = laneOn(athleteId, date.slice(0, 10)) as Lane;
    const pushedLane = laneOn(athleteId, weekStart) as Lane;
    // Nor is a stored match that could not be read "no match": the run would be graded against another workout.
    const storedMatch = await matchRead;
    const runMatch = saturday?.match ?? storedMatch ?? await copyMatchRead;
    // Until the run itself is read, the lane is the runner's say-so, else the lane this
    // run was already graded on (227) — which is what keeps a bands-only chart (a
    // teammate's view) on the same lane as the owner's verdict (Q27-3) — else their pack.
    let lane: Lane = (runMatch?.ranLane as Lane | null) ?? (runMatch?.resolvedLane as Lane | null) ?? assignedLane;
    let planBlob: unknown = null;
    // ROLE-AUDIT S15: the day's plan came from the athlete's OWN weekly_plans row (a personal or 1:1
    // trainee plan), not the club week everyone runs.
    // A failed read is an error, never "no week of their own" graded against the club's.
    const ownStored = planRowsOrThrow(indiv);
    const race = staffRaces(ownStored.map((r) => ({ ...r, athlete_id: athleteId, week_start_date: weekStart }))).get(raceKey(athleteId, weekStart));
    const ownRows = ownStored.filter((r) => (PLAN_STATUSES as readonly string[]).includes(r.status ?? ''));
    const fromOwnPlan = ownRows.length > 0;
    if (ownRows.length) {
      planBlob = ownRows[0].parsed_workouts;
    } else if (!(await noClubRead)(athleteId, weekStart)) {
      let shared = await sharedRead;
      if (isMissingColumn(shared.error, 'athlete_id')) {
        shared = await supabase
          .from('weekly_plans').select('parsed_workouts, created_at')
          .eq('coach_id', COACH_ID).eq('week_start_date', weekStart)
          .in('status', PLAN_STATUSES)
          .order('created_at', { ascending: false });
      }
      if (shared.error) throw shared.error;
      planBlob = shared.data?.length ? shared.data[0].parsed_workouts : null;
    }
    workouts = laneWeek(planBlob, lane, race);
    const workoutKey = runMatch?.workoutKey ?? null;
    const dayPlanned = isEitherOfTwo(workouts, date.slice(0, 10), workoutKey, fromOwnPlan) ? undefined : pickPlanned(workouts, dayOfWeek, workoutKey);
    if (!dayPlanned) {
      const reason = 'no planned workout for this day';
      if (wantsBands || wantsVerdict) {
        return NextResponse.json({
          ...(wantsBands ? { bands: null } : {}),
          ...(wantsVerdict ? { verdict: null } : {}),
          reason,
        });
      }
      return NextResponse.json({ segments: [], aligned: false, reason });
    }
    let planned: ParsedWorkout = dayPlanned;

    // Chart-overlay mode: the planned pace BANDS on a meter timeline. The client
    // projects them onto the activity's actual split distances (splits are not
    // always 1km). bands:null → the day has no paced plan.
    //
    // No lap fetch needed, so `?bands=1` alone answers here. Asked for alongside
    // `?verdict=1` it rides along on the plan lookup both modes share, which is
    // what the activity detail wants: one request for the overlay and the verdict.
    const bandsFor = () => wantsBands
      ? (() => {
        const bands = buildPlannedBands(planned);
        return {
          bands: bands.length ? bands : null,
          // Whether a kilometre grid is a fair frame for these bands. Answered
          // here because only this side holds the plan's steps, and the bands
          // themselves cannot tell an interval session from a continuous run —
          // see `isContinuousPlan`. Same plan content, same gate: no new surface.
          continuous: isContinuousPlan(planned),
          workoutName: planned.name,
        };
      })()
      : {};
    let bandsPayload = bandsFor();
    // ROLE-AUDIT S15: bands are "club training content" only when they come from the club week. A
    // personal plan is that person's own, so a teammate (anyone who may not read the verdict) gets
    // no bands from it: `bands: null` is the no-paced-plan state the chart already draws.
    // Nor from a race that staff wrote for them.
    if (!mayReadVerdict && (fromOwnPlan || race?.days.has(planned.dayOfWeek)) && wantsBands) bandsPayload = { bands: null };
    // Everything below this line reads the athlete's activity and its laps, which
    // is work only a verdict needs. A bands-only request stops here — and so does a
    // request for a verdict this caller may not read, which is what keeps the
    // omission above from quietly costing an activity read and a lap match.
    if (!emitVerdict) {
      if (wantsBands || wantsVerdict) {
        return NextResponse.json({ ...bandsPayload, ...(wantsVerdict ? { verdict: null } : {}) });
      }
    }

    // 2) The matched activity for that date, with its stored laps and — when the run
    //    was driven by a structured workout — the step list those laps are stamped
    //    with. Retried without `executed_workout` because migration 095 is applied by
    //    hand: without the fallback an unapplied migration returns no rows at all here,
    //    which this route would report as "no completed activity on this day".
    const activityColumns = activityColumnsEarly;
    const selectActs = (cols: string) => supabase.from('athlete_activities').select(cols);
    const dayRange = (q: ReturnType<typeof selectActs>) => q
      .eq('athlete_id', athleteId)
      .gte('start_time', `${date}T00:00:00Z`)
      .lte('start_time', `${date}T23:59:59Z`);
    let actsRes = await (actsRead ?? dayRange(selectActs(`${activityColumns}, executed_workout`)));
    if (actsRes.error) {
      if (sure.orThrow && !isMissingColumn(actsRes.error)) throw actsRes.error;
      actsRes = await dayRange(selectActs(activityColumns));
      if (sure.orThrow && actsRes.error) throw actsRes.error;
    }
    const acts = actsRes.data as SegmentActRow[] | null;
    const dayActs = (acts || []).filter((a) => activityLocalDateStr(a.start_time) === date);
    // A running plan grades runs. A ride or a swim on a plan day isn't a worse
    // version of the workout, it isn't the workout — and "closest to planned
    // distance" below would happily pick a 40 km ride over the 20 km run.
    const runActs = dayActs.filter(
      (a) => !a.activity_type || PR_RUN_TYPES.includes(a.activity_type));
    // A named activity wins: the detail page is asking about the run on screen,
    // and "closest to planned distance" would happily grade the other one.
    const pinnedId = runId;
    // Pick the activity closest to planned distance (mirrors adherence matching).
    const plannedDist = (planned.distanceMinKm || 0) * 1000;
    const activity = pinnedId
      ? runActs.find((a) => a.id === pinnedId) || null
      : runActs.sort((a, b) =>
        Math.abs((a.distance || 0) - plannedDist) - Math.abs((b.distance || 0) - plannedDist))[0] || null;

    if (!activity) {
      // Say which it was: the caller pinned an activity that exists but isn't a run.
      const reason = pinnedId && dayActs.some((a) => a.id === pinnedId)
        ? 'activity is not a run'
        : 'no completed activity on this day';
      // Still hand back the bands: the plan is real even when this route can't find
      // the run, and the caller's chart has an activity on screen either way.
      if (emitVerdict) return NextResponse.json({ ...bandsPayload, verdict: null, reason });
      return NextResponse.json({ segments: [], aligned: false, reason });
    }

    // The warm-up or cool-down saved as its own run is part of the session, not a try at it.
    if (isSatellite(activity as RunRow, dayActs as RunRow[])) {
      if (emitVerdict) return NextResponse.json({ ...bandsPayload, verdict: null, reason: 'warmup or cooldown of another run' });
      return NextResponse.json({ segments: [], aligned: false, reason: 'warmup or cooldown of another run' });
    }

    // What the grading reads besides the laps depends on the run and the day alone, so it goes out now,
    // beside the lap fetch, instead of one after another behind it. Awaited where it is used.
    const pieceRow = { id: activity.id, athlete_id: athleteId, start_time: activity.start_time };
    const streamRead = loadActivityStream(supabase, activity.id, sure);
    const attendedRead = loadAttendedLanes(supabase, [athleteId], [date.slice(0, 10)], sure);
    const piecesRead = sinceRead.then((since) => loadPieces(supabase, [pieceRow], since, sure));
    void Promise.allSettled([streamRead, attendedRead, piecesRead]);

    // 3) Ensure laps — fetch on-demand from Garmin if not cached.
    // Through the normalizer, not straight off the row: `laps` is jsonb three
    // writers have filled, and reading only Garmin's `duration` key gave every
    // Strava athlete a set of zero-duration laps — indistinguishable here from a
    // run with no markers at all.
    // Typed as StoredLap, not the narrower `Lap` the segment matcher takes: the step
    // index rides on the wider shape and is what the watch path grades from.
    let laps: StoredLap[] = normalizeStoredLaps(activity.laps);
    let executedWorkout = (activity as { executed_workout?: ExecutedWorkout | null })
      .executed_workout ?? null;
    const isStamped = (ls: StoredLap[]) => ls.some(l => l.wktStepIndex != null);
    // A watch-driven run whose stored laps predate step-index storage: the index is
    // the whole basis of the step-by-step verdict, so it is worth re-asking for. Only
    // when the row says the run came from a workout — otherwise there is nothing to
    // stamp and the refetch would be pure cost on every plain run anyone opens.
    const wantsStamps = activity.garmin_workout_id != null && !isStamped(laps);
    if (laps.length === 0 || wantsStamps || (activity.garmin_workout_id && !executedWorkout)) {
      const { data: ath, error: athError } = await supabase
        .from('athletes').select('garmin_auth').eq('id', athleteId).maybeSingle();
      if (athError && sure.orThrow) throw athError;
      if (ath?.garmin_auth) {
        try {
          const client = new GarminClient(ath.garmin_auth as GarminAuth | string);
          if (laps.length === 0 || wantsStamps) {
            // Through `narrowLaps`, not a hand-rolled map: the map this replaced kept
            // three fields, so `wktStepIndex` — the watch's own answer to "which step
            // was this" — was fetched and thrown away on the line that stored it, and
            // so were the HR and elevation the run detail's own charts draw.
            const lapData = await client.getActivitySplits(Number(activity.garmin_activity_id));
            if (lapsWorthStoring(lapData)) {
              laps = narrowLaps(lapData);
              // Best-effort cache back (ignore if column unmigrated). Not while an
              // admin views the app as somebody (lib/auth/view-as.ts): read-only.
              if (!caller.viewingAsBy) await supabase.from('athlete_activities').update({ laps })
                .eq('id', activity.id).then(() => {}, () => {});
            }
          }
          // Only worth asking once the laps are known to be stamped: without an index
          // to resolve, the step list grades nothing.
          if (!executedWorkout && isStamped(laps)) {
            executedWorkout = narrowExecutedWorkout(
              await client.getActivityWorkout(Number(activity.garmin_activity_id)));
            if (executedWorkout && !caller.viewingAsBy) {
              await supabase.from('athlete_activities')
                .update({ executed_workout: executedWorkout })
                .eq('id', activity.id).then(() => {}, () => {});
            }
          }
          await persistRefreshedGarminTokens(supabase, athleteId, client);
        } catch { /* laps and the step list are both optional */ }
      }
    }

    // 3b) The distance/time trace the plan's blocks are graded over. The stored
    //     ~1 Hz stream when there is one, otherwise the laps — even plain 1 km
    //     auto-laps place a 20 km block to within a kilometre, which is well inside
    //     the accuracy a pace verdict needs, so this works for the whole club
    //     before a single stream has been backfilled.
    const stored = await streamRead;

    const { tolerances } = await settingsPromise;
    const { paceSec } = tolerances;

    // The pack this run was actually run with — see ran-lane.ts. Resolved here, once
    // the watch's step list and the trace are in hand, and everything below (blocks,
    // watch steps, the verdict, the chart bands) is graded on it.
    const laneCache = new Map<Lane, ParsedWorkout | undefined>();
    const plannedFor = (l: Lane) => {
      if (!laneCache.has(l)) laneCache.set(l, pickPlanned(laneWeek(planBlob, l, race), dayOfWeek, workoutKey));
      return laneCache.get(l);
    };
    // The stored match belongs to this run only when the page named it.
    const ownMatch = byActivity === activity.id ? runMatch : null;
    const attendedOn = await attendedRead;
    const ranLane: RanLane = resolveRanLane({
      assigned: assignedLane,
      override: ownMatch?.ranLane ?? null,
      stored: ownMatch ? { lane: ownMatch.resolvedLane, source: ownMatch.laneSource } : null,
      attended: attendedOn(athleteId, date.slice(0, 10)),
      executed: executedWorkout,
      pushedLane,
      plannedFor,
    });
    if (ranLane.lane !== lane) {
      const relaned = plannedFor(ranLane.lane);
      if (relaned) {
        lane = ranLane.lane;
        planned = relaned;
        bandsPayload = bandsFor();
      }
    }
    const matchedLane = lane;
    // A workout recorded in pieces: the main part is graded with the figures of all of them (plan-execution/pieces.ts).
    const piecesFor = await piecesRead;
    const found = piecesFor(pieceRow, laneWeek(planBlob, lane, race).filter((w) => w.dayOfWeek === dayOfWeek));
    const pieces = found && found.workout.workoutKey === planned.workoutKey && planned.dayOfWeek === dayOfWeek ? found : null;
    const laneSource = lane === ranLane.lane ? ranLane.source : 'assigned';
    // Saved for the feed ring and the bands-only chart to read back (227, one verdict).
    if (!caller.viewingAsBy) await saveResolvedLane(supabase, activity.id, { lane, source: laneSource }, byActivity === activity.id && (!saturday || saturday.on === activity.id) ? storedMatch : null);

    // 4) Flatten + match + grade.
    const flat = flattenPlannedSteps(planned);

    // A session the coach wrote in HR is graded on HR — see segments.ts. Written in
    // beats ("דופק 150") it needs nothing; written as a percentage it needs the
    // athlete's anchor, and that read is made only when the plan actually contains
    // one, so the ~all-pace plans the club writes today pay nothing for it.
    let hrAnchorBpm: number | null = null;
    if (flat.some(s => s.hrTarget?.kind === 'pct')) {
      const { data: hrRow, error: hrError } = await supabase
        .from('athletes').select('max_hr_bpm').eq('id', athleteId).maybeSingle();
      if (hrError && sure.orThrow) throw hrError;
      hrAnchorBpm = (hrRow as { max_hr_bpm?: number | null } | null)?.max_hr_bpm ?? null;
    }
    // Graded by the steps actually run, as /api/plan-execution grades it (resolve.ts
    // stepLaps): raw 1 km auto-laps under a stuck open step scored a 14 + 7 + 7 at 52%.
    const ranLaps = stepLaps({ laps, executed_workout: executedWorkout }, laps as never) as StoredLap[];
    const joined = lapsTogether(ranLaps, pieces);
    // `score_one_truth`: laps that are clearly not the plan's steps one by one (plan-execution/session-laps.ts).
    const read = rules.oneTruth && ranLaps === laps ? readSession(flat, joined) : null;
    const allLaps = read?.laps ?? joined;
    const trace = (pieces ? traceFromLaps(lapsTogether(laps, pieces)) : null) ?? traceFromStream(stored?.series) ?? traceFromLaps(read?.laps ?? laps);
    const report = matchLapsToSteps(flat, allLaps, { ...(read ? { lapFor: read.lapFor } : {}), paceSec, hrBpm: tolerances.hrBpm, hrAnchorBpm, workOnly: rules.workOnly });
    // Block-aligned pace: each planned block graded over its own stretch of the run
    // rather than against the whole-run average. This is the fix for the verdict an
    // athlete who ran "2 km easy + 20 km at 4:25 + 8 strides" used to get — 4:33
    // against 4:25, "slower", while the 20 km block was 4:23.
    const blocks = blocksOnMain(gradePlanBlocks(flat, trace, paceSec, true), pieces);
    // Plus the order-free verdict, which is the only one an athlete who ran the
    // session off the watch (no per-step laps) can get. Always returned: when the
    // positional alignment succeeded it's a cheap cross-check, and when it failed
    // it's the answer to "did they do the workout" the caller actually wanted.
    const efforts = findPlannedEfforts(flat, allLaps, paceSec, rules.workOnly);
    // And, for a run the watch drove, the account that needs no searching at all: every
    // lap already carries the step it was, so the block does not have to be located and
    // a rep does not have to be recognised by its length. Null for the ~85% of runs
    // started as plain runs, and for a stamped run whose indices don't fit the list.
    // The device holds the copy pushed for the runner's pack at push time; graded on
    // another lane, its steps keep their shape and take this lane's paces.
    const watchFor = retargetToLane(executedWorkout, lane, plannedFor);
    const watched = watchFor
      ? gradeWatchSteps(watchFor, laps, lane, paceSec)
      : null;

    // Verdict mode: the accuracy verdict for ONE run, from the single scorer in
    // `lib/plan-execution/verdict.ts`. It is handed the same two inputs every
    // other surface uses — the whole-run metrics from the adherence engine and
    // the per-step lap match — so the ring here, the ring on the feed and the
    // ring on the coach's compliance table cannot disagree about one run.
    //
    // `efforts` answers "are there 6×400 in this run anywhere", without needing the
    // watch to have driven the workout, which is the one question `report` cannot
    // answer when the laps don't line up step for step. It used to ride along
    // UNSCORED, on the grounds that folding it in would change what the percentage
    // means. It would, and it had to: a session a set short scored 97% off its
    // whole-run distance and one block's pace while this same search, on this same
    // response, said "partially done, 15 of 19 reps at target". `buildVerdict` now
    // takes it as the fallback for the reps — see `effortPart` there.
    if (emitVerdict) {
      const graded = assessWorkout(
        buildPlannedWorkout(planned, date),
        {
          id: activity.id,
          date,
          distance: Number(activity.distance) || 0,
          duration: Number(activity.duration) || 0,
          movingDuration: activity.moving_duration != null ? Number(activity.moving_duration) : null,
          averagePace: activity.average_pace != null ? Number(activity.average_pace) : null,
          // Passed through as read (null included), as before; the engine's isRunType reads both alike.
          activityType: activity.activity_type as string | undefined,
          ...(pieces ? together(pieces) : {}),
        },
        tolerances,
      );

      // The pace row answers "did you hit the pace you were asked to run", which on
      // this plan shape is a question about one stretch of the run rather than about
      // its average — the watch's own main step if it drove the run, else the longest
      // graded block. `resolveDominantPace` makes that substitution for every surface
      // that grades a run, and it is also what puts a NUMBER in the accuracy ring:
      // see the module comment for why `comparedMin` is load-bearing.
      //
      // The average is still returned as `verdict.wholeRunPace` so the card can show
      // both, and `verdict.paceScope` names the stretch this row describes.
      // Read by its steps (ranLaps): the reps already grade every block, as /api/plan-execution
      // does — a "dominant" pace from the raw laps compared the 14 + 7 + 7 with a stride's 3:30.
      const { pace, paceScope } = ranLaps !== laps ? { pace: graded.pace, paceScope: null } : resolveDominantPace(graded.pace, watched, blocks);

      return NextResponse.json({
        ...bandsPayload,
        verdict: withWorkRan(scoreRun({
          activityId: namedRun ?? activity.id,
          athleteId,
          adherence: { ...graded, pace },
          segments: report,
          efforts,
          tolerances,
          workoutName: planned.name,
          paceScope,
          ...(rules.mainParts && ranLaps === laps ? { mainParts: mainPartsOf(watched, blocks) } : {}),
          wholeRunPace: pieces ? Number(activity.average_pace) || null : graded.pace.actual,
          matchedLane,
          laneSource,
        }, { planned, rules, laps: allLaps, lapFor: read?.lapFor, watched, blocks }), workRan(flat, read)),
        // The distance graded is of all the pieces, not of this recording.
        ...togetherFacts(pieces),
        // Beside the verdict, not inside it: the verdict is the one scored answer
        // three surfaces render, and these are the working out behind it — every
        // block rather than only the dominant one, the order-free rep check, and the
        // watch's own step-by-step account.
        //
        // None of the three is trimmed for the viewer, and none needs to be: they
        // are only reachable inside `emitVerdict`, which is self-or-staff. The
        // per-rep paces and per-step heart rates here are the finest-grained thing
        // this route holds, so if that gate is ever loosened to members they are what
        // has to be dropped first — see the exposure note in CLAUDE.md.
        blocks,
        efforts,
        watchSteps: watched,
        tolerances,
      });
    }

    // `activityId` rides along so the mentor's feedback can be keyed to the run it is
    // about, not only to the date: a day with two runs is rare but real, and the
    // feedback table's uniqueness is (athlete, date, activity).
    return NextResponse.json({ ...report, activityId: activity.id, efforts, blocks });
  } catch (error: any) {
    console.error('Academy segments error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to compute segments'), { status: 500 });
  }
}

export const GET = withServerTiming(handleGET);
