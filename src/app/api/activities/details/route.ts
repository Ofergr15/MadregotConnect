import { withServerTiming } from '@/lib/perf/server-timing';
/**
 * GET /api/activities/details?activityId=<uuid|legacy numeric>[&athleteId=]
 *
 * Returns route/splits and the activity's own summary row from what the sync
 * already stored. No live provider call — and both providers fill these columns,
 * Garmin for most of the club and Strava for the rest, which is why the splits
 * are read through one normaliser rather than one provider's key names.
 *
 * `athleteId` is optional. A caller arriving from a feed card has the activity's
 * uuid and nothing else; when it IS supplied it narrows the lookup, which is how
 * a legacy numeric garmin/strava id gets disambiguated between athletes.
 *
 * ⚠️ Exposure change (deliberate, 2026-09-03): this used to be self-or-staff.
 * It is now any verified club member — tapping a teammate's run in the feed
 * shows the same detail the runner sees. The response is the full GPS trace of a
 * run: where someone lives and when they were out. That is club-visible now by
 * product decision, so it stays behind `requireMember` (logged in AND has an
 * athletes/coaches row) and must never become public.
 *
 * `include=hr` adds `hrTrace`, the watch's heart rate thinned to ~240 points, for
 * the share card's lap chart. To the run's OWN athlete only: teammates see a
 * lap's average heart rate and nothing finer, and this does not change that.
 *
 * `include=steps` (comma-joinable with `hr`) adds `stepBands`: the run cut by the
 * workout the watch ran, with each step's target at the athlete's lane, for the share
 * card's blocks chart. The feed already carries the cut, but not the targets and not
 * the repeat lengths, which need the step list (`executed_workout`). Own run only, as
 * with `hr` — the targets are the athlete's plan.
 *
 * `include=plan_kind` (comma-joinable) adds `activity.plan_kind` ('quality' | 'long' | 'easy'): what the plan
 * says this run was, by the function of GET /api/activities?include=plan_kind, so the run page and the runs list
 * say one word. To the runner and staff only, as that list is; for anybody else, for a run with no match and for
 * a read that failed the field is not there. Asked for only by an app with `native_run_kind_from_plan` on.
 *
 * `include=plan_kind_web` is the same for the website's run page, which always asks: answered only while
 * `web_run_kind_from_plan` is on for the caller. Off, or not known: nothing is read of the plan and the field is not there.
 */
import { routeForViewer, seesFullRoute } from '@/lib/privacy/route-trim';
import { loadRouteAreas } from '@/lib/privacy/hidden-areas';
import { isFeatureEnabled } from '@/lib/features/server';
import { gpsWithheld, stripGps, youthAthleteIds } from '@/lib/youth/world';
import { qualityNames } from '@/lib/activities/quality-name';
import { repTarget, type RepTarget } from '@/lib/activities/rep-target';
import { packIndexOn } from '@/lib/groups/pack-moves';
import { NextResponse } from 'next/server';
import { errorBody, internalErrorBody } from '@/lib/api-error';
import { createServerClient } from '@/lib/supabase/server';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { hiddenFromCaller } from '@/lib/athletes/test-accounts';
import { runPrivateFromCaller } from '@/lib/feed/private-run';
import { readHiddenStats } from '@/lib/activities/hidden-stats';
import { isPendingAthlete, seesPending } from '@/lib/auth/pending-athletes';
import { displaySplits } from '@/lib/activities/km-splits';
import { perKmFromStream } from '@/lib/activities/stream-per-km';
import { loadActivityStream } from '@/lib/garmin/stream-store';
import { thinHrTrace, type HrTrace } from '@/lib/share/hr-trace';
import { normalizeStoredLaps } from '@/lib/garmin/laps';
import type { ExecutedWorkout } from '@/lib/garmin/executed-workout';
import { segmentsFromSteps, withTargets, type PlanSegment } from '@/lib/share/plan-segments';
import { groupNumberForAthlete } from '@/lib/plans/match-athlete-activities';
import type { Lane } from '@/lib/academy/group-lane';
import type { TwinCandidate } from '@/lib/academy/twins';

import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { isRunType } from '@/lib/activities/sport';
import { errorCode } from '@/lib/errors/swallowed';
export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Everything the detail UI shows above the charts. */
const SUMMARY_COLS = `
  id, athlete_id, source, strava_activity_id, garmin_activity_id,
  activity_name, activity_type, start_time,
  distance, duration, moving_duration, average_pace, average_hr, max_hr,
  calories, elevation_gain, start_lat, start_lng,
  avg_cadence, avg_stride_length, vo2max, lap_count, location_name,
  perceived_rpe, perceived_feel,
  gps_points, laps, splits, has_polyline,
  athletes!athlete_activities_athlete_id_fkey (name, avatar_url)`;

/** Same, plus the shoe attribution from migration 075 (may be unapplied). */
const SUMMARY_COLS_WITH_SHOE = `${SUMMARY_COLS}, shoes (name)`;
/** Plus the wall-clock time (migration 166, may be unapplied). */
const SUMMARY_COLS_FULL = `${SUMMARY_COLS_WITH_SHOE}, elapsed_duration`;

/** This run's word by the plan, out of its day's runs (the runs list's own function). Never throws. */
async function planKindOfRun(supabase: ReturnType<typeof createServerClient>, run: TwinCandidate, day: TwinCandidate[]) {
  try {
    const { runPlanKinds } = await import('@/lib/plans/run-plan-kind');
    const kinds = await runPlanKinds(supabase, day.some((d) => d.id === run.id) ? day : [run, ...day]);
    return kinds?.get(run.id) ?? null;
  } catch {
    return null;
  }
}

async function handleGET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const activityId = searchParams.get('activityId');
    const athleteId = searchParams.get('athleteId');

    if (!activityId) {
      return NextResponse.json({ error: 'activityId required', code: 'bad_request' }, { status: 400 });
    }
    // T111: a malformed id answered 500. `abc` became `strava_activity_id.eq.NaN`, and a
    // 36-character run of hex and dashes passed the old /^[0-9a-f-]{36}$/ but is no uuid
    // — both refused by Postgres, rethrown, and read as a server failure. Only a real
    // uuid or a provider's integer id reaches the query; anything else is the caller's.
    const isUuid = UUID_RE.test(activityId);
    const providerId = !isUuid && /^-?\d{1,16}$/.test(activityId) ? Number(activityId) : null;
    if (!isUuid && (providerId === null || !Number.isSafeInteger(providerId))) {
      return NextResponse.json({ error: 'Invalid activityId', code: 'bad_request' }, { status: 400 });
    }
    if (athleteId && !UUID_RE.test(athleteId)) {
      return NextResponse.json({ error: 'Invalid athleteId', code: 'bad_request' }, { status: 400 });
    }

    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;

    const supabase = createServerClient();

    // Prefer DB uuid; also accept legacy garmin_activity_id / strava_activity_id.
    const runQuery = (cols: string) => {
      let q = supabase.from('athlete_activities').select(cols);
      if (athleteId) q = q.eq('athlete_id', athleteId);
      if (isUuid) q = q.eq('id', activityId);
      else {
        const n = providerId as number;
        q = q.or(`strava_activity_id.eq.${Math.abs(n)},garmin_activity_id.eq.${n}`);
      }
      return q.maybeSingle();
    };

    let { data: row, error } = await runQuery(SUMMARY_COLS_FULL);
    if (error) ({ data: row, error } = await runQuery(SUMMARY_COLS_WITH_SHOE));
    if (error) {
      // Pre-075 database: no shoe_id column, so the embed can't resolve.
      ({ data: row, error } = await runQuery(SUMMARY_COLS));
    }
    if (error) throw error;
    if (!row) {
      return NextResponse.json({ error: 'Activity not found', code: 'not_found' }, { status: 404 });
    }

    const r = row as any;
    // Run detail is for runs (lib/activities/sport.ts). Strength has its own detail route
    // (/api/activities/strength); a ride or a swim has none and reads as not there.
    if (!isRunType(r.activity_type)) {
      return NextResponse.json(errorBody(404, 'Activity not found'), { status: 404 });
    }
    // A pending runner's activity reads as not there to the rest of the club (#77).
    // A QA test account's runs read as not there to everyone but itself and staff (migration 201).
    // Both checks are asked at once (they were two round trips in a row); either one hides it.
    const [pendingHidden, testHidden, privateHidden] = await Promise.all([
      r.athlete_id && !seesPending(caller, r.athlete_id) ? isPendingAthlete(supabase, r.athlete_id) : false,
      // A test account's runs read as not there to members; a test-account caller sees only its demo group.
      r.athlete_id ? hiddenFromCaller(supabase, caller, r.athlete_id) : false,
      // ROLE-AUDIT S2: a run marked "רק אני" — its author and staff only (lib/feed/private-run).
      runPrivateFromCaller(supabase, caller, r.id, r.athlete_id),
    ]);
    if (pendingHidden) {
      return NextResponse.json({ error: 'Activity not found', code: 'not_found' }, { status: 404 });
    }
    if (testHidden || privateHidden) {
      return NextResponse.json({ error: 'Activity not found', code: 'not_found' }, { status: 404 });
    }
    // The splits the UI draws, on the kilometre grid it labels them with — from
    // whichever column is the finer record of the run (see `displaySplits`). The
    // old fallback read Strava's `moving_time` off Garmin laps and binned nothing,
    // so every Garmin run shipped splits of 0:00 at pace 0:00: a splits table of
    // zeroes, a pace chart pinned flat against a y-axis labelled "-1:-28", and
    // "0 of 31 kilometres inside the target band" said about a 15 km run whose
    // laps were all there.
    const splits = displaySplits(r.splits, r.laps);

    // Everything below that needs only the row's ids goes out now, together; each is
    // awaited where it was awaited before, so what is read — and for whom — is unchanged.
    const include = new Set((searchParams.get('include') ?? '').split(',').filter(Boolean));
    const own = !!caller.athleteId && caller.athleteId === r.athlete_id;
    const wantsStream = (splits.length && r.source === 'garmin') || (include.has('hr') && own);
    // One stream read, shared: the power pass and the HR trace used to fetch it twice.
    const streamRead = wantsStream ? loadActivityStream(supabase, r.id) : null;
    const wantsSteps = include.has('steps') && own;
    const ewRead = wantsSteps
      ? Promise.resolve(supabase.from('athlete_activities').select('executed_workout').eq('id', r.id).maybeSingle())
      : null;
    const laneRead = wantsSteps ? groupNumberForAthlete(supabase, r.athlete_id) : null;
    const hiddenRead = !mayActFor(caller, r.athlete_id) ? readHiddenStats(supabase, r.id) : null;
    // The areas left out of another member's line (switch route_area_cut). Never throws; nothing is read for the runner or staff.
    const areasRead = loadRouteAreas(supabase, caller, [{ id: r.id, athleteId: r.athlete_id, points: r.gps_points }]);
    // Started early but maybe never awaited (no segments → no lane): mark them handled so a
    // failure that nobody asks about can't surface as an unhandled rejection. An await still throws.
    for (const p of [streamRead, ewRead, laneRead, hiddenRead]) p?.catch(() => {});

    // Power and performance condition live only in the per-sample trace (#74).
    // Laps already carrying power (Strava with a meter) keep their own number.
    if (splits.length && r.source === 'garmin') {
      const stream = await streamRead;
      const series = stream?.series;
      if (series?.pc || series?.pw) {
        const pc = perKmFromStream(splits, series.d, series.pc);
        const pw = perKmFromStream(splits, series.d, series.pw, { skipZero: true });
        splits.forEach((s, i) => {
          if (series.pc) s.performanceCondition = pc[i];
          if (s.averagePower == null) s.averagePower = pw[i];
        });
      }
    }

    let hrTrace: HrTrace | undefined;
    if (include.has('hr') && own) {
      const series = (await streamRead)?.series;
      hrTrace = series ? thinHrTrace(series.d, series.hr) : [];
    }
    let stepBands: PlanSegment[] | null | undefined;
    if (include.has('steps') && own) {
      // Its own read: `executed_workout` is migration 095, and an unapplied column
      // must cost the targets, not the whole detail response.
      const { data: ew } = (await ewRead)!;
      // Stored already narrowed (see the segments route), so it is read as it is.
      const stored = (ew as { executed_workout?: ExecutedWorkout | null } | null)?.executed_workout ?? null;
      const workout = stored && Array.isArray(stored.steps) ? stored : null;
      const segments = segmentsFromSteps(normalizeStoredLaps(r.laps), workout);
      // The pack not read costs the targets, not the run: the blocks go out without them.
      const lane = segments ? await laneRead!.catch(() => null) : null;
      stepBands = segments && lane ? withTargets(segments, workout, lane as Lane) : segments;
    }

    // The summary row, shaped like the list endpoint's rows so the detail UI can
    // take either one. `gps_points`/`laps`/`splits` are dropped from it — they're
    // already the top-level `gpsPoints`/`splits`, and repeating a 60KB trace
    // doubles the response.
    const { gps_points, laps: _laps, splits: _splits, athletes, shoes, ...rest } = r;
    const activity = {
      ...rest,
      athlete_name: athletes?.name || 'Unknown',
      athlete_avatar_url: athletes?.avatar_url ?? null,
      shoe_name: shoes?.name ?? null,
    };
    // Exact coordinates follow the same rule as the trace (route-trim.ts): a teammate never
    // gets the start point — it is where the runner lives far more often than the trimmed
    // 200 m hides. Owner and staff keep them. `location_name` (a place name the feed already
    // shows members) stays.
    if (!seesFullRoute(caller, r.athlete_id)) {
      (activity as Record<string, unknown>).start_lat = null;
      (activity as Record<string, unknown>).start_lng = null;
    }
    // U21 youth (migration 414): no map and no coordinates of a youth's run, to anyone, and no
    // map of anyone for a youth caller. Data-based; with no youth this is one empty read.
    const noGps = gpsWithheld(await youthAthleteIds(supabase), caller, r.athlete_id);

    // Stats the runner hid in the share sheet (feed_items.payload.hiddenFields) are withheld
    // here too from everyone but the runner and staff, as the feed card already does
    // (lib/feed/project.ts maskHiddenStats). Total distance and time stay. A per-km split's
    // duration IS its pace, so it goes with pace; its distance stays.
    let paceHidden = false;
    if (!mayActFor(caller, r.athlete_id)) {
      const hidden = (await hiddenRead)!;
      paceHidden = hidden.has('pace');
      if (hidden.has('pace')) {
        activity.average_pace = null;
        activity.avg_stride_length = null; // with the cadence it is the pace
        for (const sp of splits as unknown as Array<Record<string, unknown>>) { sp.averagePace = null; sp.duration = null; }
      }
      if (hidden.has('heart_rate')) {
        activity.average_hr = null;
        activity.max_hr = null;
        for (const sp of splits as unknown as Array<Record<string, unknown>>) sp.averageHR = null;
      }
      if (hidden.has('calories')) activity.calories = null;
    }

    // The coach's name for the day's quality session, when this run is it — the same
    // rule as the feed card (lib/activities/quality-name.ts). Never fails the page.
    let qualityName: string | null = null;
    const mayKind = !!r.athlete_id && mayActFor(caller, r.athlete_id);
    const wantsKind = mayKind && (include.has('plan_kind') || (include.has('plan_kind_web')
      && await isFeatureEnabled('web_run_kind_from_plan', caller.athleteId, supabase).catch(() => false)));
    // With `plan_kind` the day's runs carry what pairs a run with its second recording (the match may sit on either).
    const dayCols: string = wantsKind ? 'id, athlete_id, start_time, distance, duration, source' : 'id, athlete_id, start_time, distance';
    let dayRuns: TwinCandidate[] | null = null;
    try {
      const { data: sameDay } = await supabase.from('athlete_activities').select(dayCols).or(RUNS_ONLY_OR)
        .eq('athlete_id', r.athlete_id).gte('start_time', `${String(r.start_time).slice(0, 10)}T00:00:00`).lte('start_time', `${String(r.start_time).slice(0, 10)}T23:59:59.999`);
      dayRuns = (sameDay as unknown as TwinCandidate[] | null) ?? null;
      qualityName = (await qualityNames(supabase, (sameDay || []) as never)).get(r.id) ?? null;
    } catch { /* the watch's name, then */ }

    // What the plan says this run was. Loaded and read only when asked; a failed read says nothing.
    const kindRead = wantsKind && dayRuns ? planKindOfRun(supabase, r, dayRuns) : null;

    // The reps' target for this runner's pack, from the workout on their watch.
    let repTargetOut: RepTarget | null = null;
    try {
      const [{ data: ex }, packOf] = await Promise.all([
        supabase.from('athlete_activities').select('executed_workout').eq('id', r.id).maybeSingle(),
        packIndexOn(supabase, r.athlete_id),
      ]);
      // The pack not read: no target, never another pack's.
      if (packOf) repTargetOut = repTarget((ex as { executed_workout?: unknown } | null)?.executed_workout, packOf(String(r.start_time)));
    } catch { /* no target: the chart draws without one */ }

    const planKind = await kindRead;
    if (planKind) (activity as Record<string, unknown>).plan_kind = planKind;

    const hiddenAreas = (await areasRead).of(r.id);
    const shownRoute = noGps ? null : routeForViewer(gps_points || [], caller, r.athlete_id, undefined, hiddenAreas);

    // The reps' target is the pace this runner's pack was asked for: with pace hidden it is
    // withheld from a teammate like the pace itself, and `paceHidden` says so explicitly so a
    // client never has to infer the mask from a missing average (the runner and staff: never).
    return NextResponse.json({
      qualityName,
      repTarget: paceHidden ? null : repTargetOut,
      ...(paceHidden ? { paceHidden: true } : {}),
      // Start/finish privacy zone: a teammate never receives the first/last 200 m.
      gpsPoints: shownRoute ?? [],
      splits,
      hasPolyline: noGps || (hiddenAreas !== 'off' && !shownRoute) ? false : !!r.has_polyline,
      source: r.source || 'strava',
      activity: noGps ? stripGps(activity) : activity,
      ...(hrTrace ? { hrTrace } : {}),
      ...(stepBands !== undefined ? { stepBands } : {}),
    });
  } catch (error: any) {
    console.error('Activity details error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to fetch'), { status: 500 });
  }
}

export const GET = withServerTiming(handleGET);
