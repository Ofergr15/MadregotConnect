/**
 * POST /api/strava/sync-activities
 * Body: { athleteId?: string, recentOnly?: boolean, secondSource?: boolean, suppressPush?: boolean }
 *
 * Syncs Strava runs into athlete_activities (laps + gps_points + GPX).
 * When athleteId is omitted, syncs every athlete with data_source=strava.
 *
 * PATCH /api/strava/sync-activities
 * Staff-only one-shot repair of runs already stored without geometry. See the
 * handler's own comment — the POST path only reaches an athlete's backlog when
 * that athlete personally opens the app.
 */
import { omitStoredGps, youthGpsStoreGuard } from '@/lib/youth/no-gps-store';
import { NextResponse } from 'next/server';
import { isStravaStrength } from '@/lib/activities/kinds';
import { syncStravaStrength } from '@/lib/activities/strength-sync';
import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { decrypt } from '@/lib/encryption';
import { COACH_ID } from '@/lib/constants';
import { StravaClient, type StravaTokens } from '@/lib/strava/client';
import {
  enrichStravaActivity,
  getValidStravaToken,
  isMissingColumnError,
  needsStravaEnrich,
} from '@/lib/strava/enrich';
import { routeFromSummaryPolyline } from '@/lib/strava/polyline';
import { backfillStravaLaps } from '@/lib/strava/backfill-laps';
import { backfillStravaRoutes } from '@/lib/strava/backfill-routes';
import { hideRun, isStravaPrivate, syncStravaPrivacy } from '@/lib/strava/privacy';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { matchAthleteActivities } from '@/lib/plans/match-athlete-activities';
import { checkAndAwardBadges } from '@/lib/badges/award-engine';
import { notifyNewRecords } from '@/lib/prs/new-record-alert';
import { checkAndAwardChallenges } from '@/lib/challenges/engine';
import { notifyTeammatesOfActivity } from '@/lib/push';
import { checkShoeAlert } from '@/lib/shoes';
import { notifyMainWorkoutFeedback } from '@/lib/post-workout';
import { BOTH_ENRICH_LIMIT } from '@/lib/strava/poll-both';
import { findCrossSourceDuplicate, matchesStoredActivity, type StoredActivity } from '@/lib/activity-dedup';
import { requireCallerForAthlete, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { looksLikeAuthFailure, markProviderAuthFailed, markProviderSynced } from '@/lib/providers/health';
import { fillMissingProfileFields, stravaProfileFields } from '@/lib/providers/profile';
import { readJsonObject } from '@/lib/api/parse-body';

/** How recent a run must be for the insert to re-check the table for a twin (see the run loop). */
const LIVE_TWIN_CHECK_MS = 3 * 24 * 60 * 60 * 1000;

/** A run that ended longer ago than this is stored and announced to nobody (as in the Garmin sync). */
const NEWS_MS = 24 * 60 * 60 * 1000;

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * HTTP entry point. Same gate as the Garmin sync: your own athleteId, or staff
 * for a whole-club sync.
 *
 * The Strava webhook calls `runStravaSyncRequest` below directly rather than
 * coming through here, exactly as the crons do for Garmin. It used to POST a
 * synthetic Request at this handler — which carries no session, so the gate
 * denied it, and the webhook then acked Strava with a cheerful 200 having done
 * nothing at all. A real-time sync that silently never ran is worse than no
 * webhook, because the green 200 is what hides it.
 */
export async function POST(request: Request) {
  // readJsonObject: a body of `null` used to destructure into a TypeError — a 500.
  const { athleteId } = (await readJsonObject(request.clone())) as { athleteId?: string };
  const { denied } = await requireCallerForAthlete(request, athleteId);
  if (denied) return denied;
  return runStravaSyncRequest(request);
}

/**
 * The sync itself, with no auth of its own — callers must have established
 * theirs. Reachable in-process only (the webhook, which Strava authenticates by
 * the verify-token handshake on the GET above); it is not exported through any
 * route of its own.
 */
export async function runStravaSyncRequest(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const athleteId = body?.athleteId as string | undefined;

    // suppressPush: skip the inline post-workout feedback nudge — mirrors
    // garmin/sync-activities' same param, for a future cron teaser to reuse.
    const suppressPush = !!body?.suppressPush;

    // recentOnly: fetch this fortnight instead of the rolling 180 days. For the
    // 5-minute poll, whose whole question is "is there a run we haven't seen?" —
    // one page instead of two, every ten minutes, all day. Named for the intent
    // rather than taking a page count, so a caller can't dial the club's shared
    // Strava quota up from the outside.
    const recentOnly = !!body?.recentOnly;

    // secondSource: the scheduled visit to a member Garmin already covers (lib/strava/poll-both).
    // Few laps per visit, no history.
    const secondSource = !!body?.secondSource;
    const supabase = createServerClient();
    // S5 (flag `youth_no_gps_store`, off): no GPS stored for a U21 youth's run (lib/youth/no-gps-store.ts).
    const noYouthGps = await youthGpsStoreGuard(supabase);

    // .returns<any[]>() — cols is a runtime string (not a literal), so Supabase
    // can't infer a field-shaped row type from it; that would otherwise fall
    // back to a useless generic error type instead of the athletes row shape.
    const fetchAthletes = (cols: string) => (
      athleteId
        ? supabase.from('athletes').select(cols).eq('id', athleteId).not('strava_auth', 'is', null).returns<any[]>()
        : supabase.from('athletes').select(cols).eq('data_source', 'strava').not('strava_auth', 'is', null)
            .or(`coach_id.eq.${COACH_ID},coach_id.is.null`).returns<any[]>()
    );
    // gender/birth_date ride along for the profile auto-fill below — Strava can
    // answer the first of those two.
    let { data: athletes, error: athError } = await fetchAthletes('id, name, strava_auth, data_source, active_shoe_id, gender, birth_date');
    if (athError?.code === '42703') {
      // active_shoe_id not migrated yet — degrade to the pre-shoes shape
      // rather than failing sync for every athlete over one missing column.
      ({ data: athletes, error: athError } = await fetchAthletes('id, name, strava_auth, data_source, gender, birth_date'));
    }
    if (athError) throw athError;
    if (!athletes?.length) {
      return NextResponse.json({ synced: 0, message: 'No athletes with Strava auth found' });
    }

    let totalSynced = 0;
    const results: Array<{
      athleteId: string;
      name: string;
      synced: number;
      /** The stored credential is dead: the member has to reconnect, a retry won't help. */
      authFailed?: boolean;
      /** Strava answered 429: the app's quota is used up for now, nobody else should be asked. */
      rateLimited?: boolean;
      fetched?: number;
      runs?: number;
      /** Strength sessions stored (flag strength_training). */
      strength?: number;
      /** Routes recovered onto runs already stored without one. */
      routesAdded?: number;
      /**
       * GPS-less Strava recordings passed over (distance 0). Reported because
       * the alternative is a silent drop: if this number is ever large for an
       * athlete whose runs are genuinely missing, this is where to look.
       */
      skippedDistanceless?: number;
      /** "Only You" runs left out because they can't be stored as private yet (migration 463). */
      skippedPrivate?: number;
      planMatches?: number;
      /** Columns the provider profile auto-fill wrote (gender / birth_date). */
      profileFilled?: string[];
      error?: string;
    }> = [];

    const isRun = (a: { type?: string; sport_type?: string }) => {
      const t = a.type || a.sport_type || '';
      return t === 'Run' || t === 'TrailRun' || t === 'VirtualRun';
    };

    // Enrichment (laps + GPX) costs two or three Strava calls per run against a
    // 100-per-15-minutes limit, so it runs on a budget — and the budget is
    // club-wide, where it used to be reset inside the athlete loop: a sync of N
    // Strava athletes could spend N × 15 × ~3 calls and breach the limit.
    //
    // Two budgets, because one number cannot do both jobs:
    //
    //   RECENT    the live path. A run someone finished this morning must get its
    //             laps on this sync, not eventually.
    //   BACKFILL  the history. The old code had a hard 45-day gate and no
    //             backfill at all, which is why 170 of 175 Strava runs have no
    //             laps: past the window a run could never be enriched however
    //             many times the sync passed over it, so the backlog was
    //             permanent and the splits table had nothing to show.
    //
    // Keeping them apart is the whole point — one shared budget would let a
    // 154-run historical backlog crowd out a run finished an hour ago.
    // `needsEnrich` goes false once laps are stored (enrich writes `[]` when
    // Strava has none), so each sync spends the backfill budget on the next slice
    // and the backlog drains instead of being retried forever.
    const RECENT_ENRICH_LIMIT = secondSource ? BOTH_ENRICH_LIMIT : 15;
    const BACKFILL_ENRICH_LIMIT = secondSource ? 0 : 10;
    const RECENT_MS = 45 * 24 * 60 * 60 * 1000;
    let recentEnriched = 0;
    let backfilled = 0;
    let rateLimited = false;
    const onRateLimited = () => { rateLimited = true; };
    // Claims a slot from the right budget, so callers cannot forget to count.
    const shouldEnrich = (startLocal: string) => {
      if (rateLimited) return false;
      if (Date.now() - new Date(startLocal).getTime() < RECENT_MS) {
        if (recentEnriched >= RECENT_ENRICH_LIMIT) return false;
        recentEnriched++;
        return true;
      }
      if (backfilled >= BACKFILL_ENRICH_LIMIT) return false;
      backfilled++;
      return true;
    };

    for (const athlete of athletes) {
      if (!athlete.strava_auth) continue;
      try {
        const auth = decrypt(athlete.strava_auth as string) as StravaTokens;
        // Unknown reason (no callback fired) keeps the old reading: refused.
        let refreshRefused = true;
        // A holder, not a let: TypeScript takes a let written only in a callback for its first value.
        const refresh: { status: number | null } = { status: null };
        const token = await getValidStravaToken(supabase, athlete.id, auth, (f) => { refreshRefused = f.refused; refresh.status = f.status; });
        if (!token) {
          // A refresh token Strava won't exchange is dead for good — the athlete
          // deauthorised the app, or revoked it from their Strava settings. This
          // branch has always existed and has always been silent, so the profile
          // screen kept saying "Connected" while nothing could ever sync again.
          //
          // R12: only a refusal says that. A 429 / 5xx / timeout on the token call
          // used to land here too and tell the member to reconnect a working account;
          // that one is logged and left for the next sync.
          if (refreshRefused) await markProviderAuthFailed(supabase, athlete.id, 'strava');
          else console.warn('Strava token refresh failed (temporary), athlete', athlete.id);
          results.push({
            athleteId: athlete.id,
            name: athlete.name,
            synced: 0,
            ...(refresh.status === 429 ? { rateLimited: true } : {}),
            ...(refreshRefused ? { authFailed: true } : {}),
            error: refreshRefused ? 'Token refresh failed' : 'Token refresh failed (temporary)',
          });
          continue;
        }

        const client = new StravaClient(token);
        // Rolling 180 days on a login, so a first connection brings a history;
        // 14 days and a single page on the poll, because 100 runs in a fortnight
        // is not a thing and the second page would be a request spent proving it.
        const windowDays = recentOnly ? 14 : 180;
        const after = Math.floor((Date.now() - windowDays * 24 * 60 * 60 * 1000) / 1000);
        const activities = await client.getAllActivities({ after, maxPages: recentOnly ? 1 : 5, perPage: 100 });

        // Strava answered, so the credential works — stamped before the run filter
        // below, because "no runs in 180 days" is a healthy connection.
        await markProviderSynced(supabase, athlete.id, 'strava');

        // Gender only: Strava's API carries `sex` but no birth date, so a
        // Strava-only member is still asked for theirs. Not on the polls: with no birth date to
        // give, the answer never completes the row, so every poll spent a second request on it.
        const filledProfile = recentOnly ? [] : await fillMissingProfileFields(
          supabase,
          athlete.id,
          athlete as { gender?: string | null; birth_date?: string | null },
          () => stravaProfileFields(client),
        );
        // A run uploaded twice with one copy hidden: the open copy is stored first, the hidden one is its twin.
        const runActivities = activities.filter(isRun).sort((a, b) => Number(isStravaPrivate(a)) - Number(isStravaPrivate(b)));
        // Strength (flag strength_training, per athlete): duration + HR only; Garmin's copy wins.
        let strengthInserted = 0;
        try {
          strengthInserted = await syncStravaStrength(supabase, athlete.id, activities.filter(isStravaStrength) as never);
        } catch (e) {
          console.error('Strava strength sync failed (runs continue):', e);
        }

        type ExistingRow = StoredActivity & { id: string; strava_activity_id: number | null; garmin_activity_id?: number | null; source: string | null; laps: unknown; strava_gpx_url?: string | null };
        let hasGpxColumn = true;
        // Every stored row, paged (task 194): past PostgREST's silent 1000-row cap
        // the older runs were missing from existingByStrava, so each sync treated
        // them as new and re-ran their enrichment.
        const readExisting = (cols: string) => fetchAllRows<ExistingRow>((from, to) => supabase
          .from('athlete_activities')
          .select(cols)
          .eq('athlete_id', athlete.id)
          .order('id')
          .range(from, to)
          .returns<ExistingRow[]>());
        let existing: ExistingRow[];
        try {
          existing = await readExisting('id, strava_activity_id, garmin_activity_id, source, start_time, distance, duration, laps, strava_gpx_url');
        } catch (existingError) {
          if (!isMissingColumnError(existingError as { code?: string; message?: string })) throw existingError;
          // Pre-migration-051 database. Without this fallback the lookup came
          // back empty, every run looked new, and enrichment never ran.
          hasGpxColumn = false;
          existing = await readExisting('id, strava_activity_id, garmin_activity_id, source, start_time, distance, duration, laps');
        }

        // Runs already stored whose privacy changed in Strava since the last sync.
        await syncStravaPrivacy(supabase, athlete.id, activities.filter((a) => isRun(a) || isStravaStrength(a)), existing);

        const existingByStrava = new Map<number, { id: string; needsEnrich: boolean }>();
        for (const e of existing || []) {
          if (e.strava_activity_id) {
            existingByStrava.set(e.strava_activity_id, {
              id: e.id,
              needsEnrich: needsStravaEnrich(e, hasGpxColumn),
            });
          }
        }

        // Which already-stored runs still have no route, and whether each one
        // currently claims to have one. Fetched as its own query rather than
        // added to the lookup above on purpose: gps_points holds thousands of
        // coordinates per row, so selecting the column just to test it for null
        // would pull megabytes per athlete across the whole history.
        //
        // Measured on production before this change: 171 of 175 Strava runs had
        // no route at all, and 112 of those had has_polyline = true — the feed
        // was reserving a map area for runs whose geometry had been thrown away.
        const routeless = new Map<number, boolean>();
        const { data: routelessRows, error: routelessError } = await supabase
          .from('athlete_activities')
          .select('strava_activity_id, has_polyline')
          .eq('athlete_id', athlete.id)
          .eq('source', 'strava')
          .is('gps_points', null)
          .not('strava_activity_id', 'is', null)
          .returns<Array<{ strava_activity_id: number | null; has_polyline: boolean | null }>>();
        if (routelessError) {
          // Repairing old rows is a bonus pass; never fail the whole sync for it.
          console.warn(`Routeless lookup for ${athlete.id} skipped:`, routelessError.message);
        }
        for (const r of routelessRows || []) {
          if (r.strava_activity_id != null) routeless.set(r.strava_activity_id, !!r.has_polyline);
        }
        let routesAdded = 0;

        // The cross-source twin check below, against rows already in hand (Sentry WEB-6).
        // It used to be one athlete_activities query PER new run, and a run that has a
        // Garmin twin is skipped, never stored under its strava_activity_id — so it is
        // "new" again on every sync. An athlete with both providers re-ran that query
        // for every Garmin-exported run in the window, every poll and every app open:
        // up to ~150 sequential reads in one invocation. `existing` is already every
        // row this athlete has (paged), so the same comparison runs in memory. Runs
        // inserted by this loop join the pool, exactly as the per-run query saw them.
        const twinPool: StoredActivity[] = (existing || []).map((e) => ({
          start_time: e.start_time, distance: e.distance, duration: e.duration,
        }));

        let synced = 0;
        let skippedDistanceless = 0;
        let skippedPrivate = 0;
        // A failed write is repeated by the next sync's comparison; the other runs still import.
        const hideNow = (id: string) => hideRun(supabase, id).catch((e) => console.error('strava privacy: not hidden, next sync repeats it:', id, e));
        let storedPrivate = 0;
        const insertErrors: string[] = [];
        // Post-workout feedback nudge (same purpose as Garmin sync's) needs
        // the newest genuinely-new activity's details after the loop below.
        const newActivityPushInfo: Array<{ activityId: number; distance: number; activityType: string; startTimeLocal: string; durationSec: number }> = [];
        for (const a of runActivities) {
          const known = existingByStrava.get(a.id);
          if (known) {
            // Recover the route from the summary polyline this list response
            // already carries. Deliberately NOT behind shouldEnrich: that gate
            // protects the rate-limited streams call, and applying it here would
            // leave every run older than 45 days permanently map-less. This
            // costs no request at all, so there is no budget to protect.
            const claimsRoute = routeless.get(a.id);
            if (claimsRoute !== undefined) {
              const route = routeFromSummaryPolyline(a.map?.summary_polyline);
              // Nothing to draw and the flag already admits it: leave the row
              // alone instead of writing the same `false` back on every sync.
              if ((route || claimsRoute) && !noYouthGps(athlete.id)) {
                const { error: routeError } = await supabase
                  .from('athlete_activities')
                  .update(
                    route
                      ? { gps_points: route, has_polyline: true }
                      // Strava has no route for this run (treadmill, or a manual
                      // entry). Clear the flag so hasRoute in lib/feed/project.ts
                      // stops promising a map that cannot be drawn. gps_points
                      // stays NULL rather than [] — "no route" and "not fetched"
                      // should not become indistinguishable.
                      : { has_polyline: false },
                  )
                  .eq('id', known.id);
                if (routeError) {
                  console.warn(`Route repair for Strava activity ${a.id} failed:`, routeError.message);
                } else if (route) {
                  routesAdded++;
                }
              }
            }
            if (known.needsEnrich && shouldEnrich(a.start_date_local)) {
              await enrichStravaActivity(supabase, client, {
                athleteId: athlete.id,
                stravaActivityId: a.id,
                activityName: a.name,
                startTimeLocal: a.start_date_local,
                rowId: known.id,
                onRateLimited,
              });
            }
            continue;
          }

          const durationSec = a.moving_time || a.elapsed_time;
          const distanceM = a.distance;

          // A recording with no distance is not a run this app can hold. Strava
          // reports `distance: 0` for a GPS-less capture — heart rate and
          // calories and nothing else — and such a row arrives with no distance,
          // no pace (average_pace is null by the formula below), no route, and a
          // start time that isn't even local: with no GPS Strava has no timezone
          // to localize with, so start_date_local comes back as UTC.
          //
          // Which makes it worse than merely empty. It is a PHANTOM COPY. One
          // athlete's account held ten of these (measured 2026-09-08), every one
          // of them a second record of a run already imported from Garmin — and
          // undetectable as such, because hasCrossSourceDuplicate below bails on
          // a zero distance (activity-dedup.ts:61) and the UTC timestamp lands
          // ~2.5h from the Garmin row regardless. They were announced to the
          // whole club as "0.0 ק"מ" apiece.
          //
          // What this costs: an HR-only record is discarded rather than kept
          // pace-less. Accepted, because nothing in the app reads such a row —
          // volume, pace, badges, challenges, shoe mileage and the map all need
          // a distance. A treadmill run with a distance typed into Strava by
          // hand is unaffected; it has one.
          if (!distanceM || distanceM <= 0) {
            skippedDistanceless++;
            continue;
          }

          // Garmin can auto-export this same run to Strava — garmin/sync-activities
          // already inserted it under a positive garmin_activity_id, which
          // existingByStrava (keyed by strava_activity_id) can never match. Without
          // this check every such run gets counted twice (badges, challenges, shoe
          // mileage, teammate pushes). See hasCrossSourceDuplicate's own comment.
          // `elapsed_time` (not moving_time): the overlap test compares wall clock
          // against the other source's stored duration, and a run's moving time is
          // shorter than the span it actually occupied.
          if (matchesStoredActivity(twinPool, a.start_date_local, distanceM, a.elapsed_time)) {
            continue;
          }
          // The pool was read before this loop, which makes Strava calls for earlier runs,
          // and a Garmin sync for this athlete can store this same run meanwhile (the app's
          // sync button runs both at once). For a run from the last few days, the only
          // ones another sync can be writing right now, look once more in the table itself
          // before inserting; older runs stay on the in-memory check (WEB-6).
          const onlyMe = isStravaPrivate(a);
          if (Date.now() - Date.parse(a.start_date_local) < LIVE_TWIN_CHECK_MS) {
            const liveTwin = await findCrossSourceDuplicate(supabase, athlete.id, a.start_date_local, distanceM, a.elapsed_time);
            if (liveTwin) {
              if (onlyMe && liveTwin.source !== 'strava') await hideNow(liveTwin.id);
              continue;
            }
          }

          // The list response carries the entire route as an encoded polyline,
          // and this used to reduce it to `has_polyline: !!…` and drop the
          // geometry on the floor. Decoding it needs no extra request, so a new
          // run has its map from the moment it lands — including the runs
          // enrichment will never reach, which is nearly all of them (newest 15,
          // under 45 days old). Enrichment overwrites this with the finer
          // streams trace when it does run.
          const route = routeFromSummaryPolyline(a.map?.summary_polyline);

          // garmin_activity_id is NOT NULL + UNIQUE(athlete_id, garmin_activity_id).
          // Never reuse a shared sentinel like -1 — that only lets one Strava row insert.
          // Negative Strava id stays out of the positive Garmin id space.
          const fullRow = {
            athlete_id: athlete.id,
            strava_activity_id: a.id,
            garmin_activity_id: -a.id,
            source: 'strava',
            activity_name: a.name,
            activity_type:
              a.type === 'TrailRun' || a.sport_type === 'TrailRun'
                ? 'trail_running'
                : 'running',
            start_time: a.start_date_local,
            distance: Math.round(distanceM),
            duration: Math.round(durationSec),
            average_pace: distanceM > 0 ? Math.round(durationSec / (distanceM / 1000)) : null,
            // Rounded on the way in: Strava reports HR as a float
            // (136.13351431391905), Garmin as an integer. A bpm is only ever
            // meaningful to the whole beat, and every reader of these columns
            // would otherwise have to round for itself — which is how the feed
            // card ended up printing all 17 digits.
            average_hr: a.average_heartrate ? Math.round(a.average_heartrate) : null,
            max_hr: a.max_heartrate ? Math.round(a.max_heartrate) : null,
            // Almost always null: Strava returns calories on the *detail*
            // endpoint, not on the list this pages through. enrichStravaActivity
            // fills it in from the detail it fetches. Kept as a cheap best case in
            // case a future list response carries it.
            calories: a.calories || null,
            elevation_gain: a.total_elevation_gain || null,
            start_lat: a.start_latlng?.[0] || null,
            start_lng: a.start_latlng?.[1] || null,
            end_lat: a.end_latlng?.[0] || null,
            end_lng: a.end_latlng?.[1] || null,
            moving_duration: a.moving_time ? Math.round(a.moving_time) : null,
            // Pauses included (#136, migration 166) — `duration` above is the moving time.
            elapsed_duration: a.elapsed_time ? Math.round(a.elapsed_time) : null,
            gps_points: route,
            has_polyline: !!route,
            shoe_id: athlete.active_shoe_id || null,
            // "Only You" in Strava: the feed trigger writes the card private in this same insert
            // (migration 463). Named only on such a run, so before 463 it alone is refused.
            ...(onlyMe ? { strava_private: true } : {}),
          };
          const row = noYouthGps(athlete.id) ? omitStoredGps(fullRow) : fullRow;

          let { data: inserted, error: insertError } = await supabase
            .from('athlete_activities')
            .upsert(row, {
              onConflict: 'athlete_id,garmin_activity_id',
              ignoreDuplicates: true,
            })
            .select('id')
            .maybeSingle();

          if (insertError?.code === '42703' || insertError?.code === 'PGRST204') {
            // shoe_id (075) or elapsed_duration (166) not migrated yet — retry without
            // them rather than failing sync for every athlete over one missing column.
            const { shoe_id, elapsed_duration, ...rowWithoutShoe } = row;
            ({ data: inserted, error: insertError } = await supabase
              .from('athlete_activities')
              .upsert(rowWithoutShoe, {
                onConflict: 'athlete_id,garmin_activity_id',
                ignoreDuplicates: true,
              })
              .select('id')
              .maybeSingle());
          }
          if (insertError && onlyMe && isMissingColumn(insertError, 'strava_private')) {
            // Can't be stored as private: not stored at all. The first sync after 463 brings it in.
            skippedPrivate++;
            continue;
          }
          if (insertError) {
            insertErrors.push(`${a.id}: ${insertError.message}`);
            console.error('Strava activity insert failed:', a.id, insertError);
            continue;
          }
          // Another overlapping sync inserted it after our initial lookup.
          if (!inserted) {
            // That sync may have listed it while it was still open in Strava.
            if (onlyMe) {
              const { data: theirs } = await supabase.from('athlete_activities').select('id')
                .eq('athlete_id', athlete.id).eq('strava_activity_id', a.id).limit(1).maybeSingle();
              if (theirs) await hideNow(theirs.id);
            }
            continue;
          }
          twinPool.push({ start_time: row.start_time, distance: row.distance, duration: row.duration });

          // Notify group teammates this athlete just finished a run — only
          // reachable here because `row` is a genuinely NEW insert (every
          // activity already known via `existingByStrava` hit `continue`
          // above, and a same-conflict race just above also `continue`d).
          // Never let a push failure break the sync itself. A private run is nobody's news.
          if (onlyMe) storedPrivate++;
          else try {
            await notifyTeammatesOfActivity({
              athleteId: athlete.id,
              activityKey: inserted.id,
              activityId: inserted.id,
              distanceMeters: row.distance,
              // A first Strava connection backfills history as new rows here, so
              // "new" alone is not grounds for a push — notifyTeammatesOfActivity
              // drops anything that finished over a day ago.
              startTime: row.start_time,
              durationSeconds: row.duration,
            });
          } catch (notifyErr) {
            console.warn(`Teammate notify for Strava activity ${a.id} failed:`, notifyErr);
          }

          if (shouldEnrich(a.start_date_local)) {
            await enrichStravaActivity(supabase, client, {
              athleteId: athlete.id,
              stravaActivityId: a.id,
              activityName: a.name,
              startTimeLocal: a.start_date_local,
              rowId: inserted?.id ?? null,
              onRateLimited,
            });
          }
          synced++;
          // garmin_activity_id (the field the feedback push links to) holds
          // -a.id for Strava rows — see the row's own comment above.
          newActivityPushInfo.push({
            activityId: -a.id,
            distance: row.distance,
            activityType: row.activity_type,
            startTimeLocal: a.start_date_local,
            durationSec,
          });
        }

        // The runs that are news. A Strava-only run can be found days late (a webhook that is
        // silent, a slow poll): it is stored in its own place and nobody is asked about it.
        // The Garmin sync has had the same rule since its first-import fix. Whoever asked for the sync:
        // a Strava notification can be late too, and names no second source.
        const recentNew = newActivityPushInfo.filter((r) => Date.now() - (Date.parse(r.startTimeLocal) + r.durationSec * 1000) < NEWS_MS);
        const quiet = recentNew.length === 0;

        // One check per batch (not per activity) — checkShoeAlert already
        // sums every activity on the shoe.
        if (athlete.active_shoe_id && recentNew.length > 0) {
          await checkShoeAlert(athlete.active_shoe_id);
        }

        // Post-workout nudge — pushes the day's MAIN workout's feedback
        // prompt (longest by distance across ALL of that athlete's
        // activities that day, not just this call's newActivityPushInfo, and
        // ledgered per athlete+day) — see notifyMainWorkoutFeedback's own
        // comment. Previously Strava-synced athletes never got this at all
        // (only Garmin did), and syncing more than once in a day could fire
        // it multiple times, each only considering that call's own batch.
        if (!suppressPush && recentNew.length > 0) {
          const newest = recentNew.reduce((a, b) => (new Date(a.startTimeLocal) > new Date(b.startTimeLocal) ? a : b));
          await notifyMainWorkoutFeedback({ athleteId: athlete.id, dateStr: newest.startTimeLocal.split('T')[0] });
        }

        let planMatches = 0;
        try {
          planMatches = (await matchAthleteActivities(supabase, athlete.id)).matched;
        } catch (matchError) {
          // Migration 043 may not be applied yet; activity sync itself should still succeed.
          console.warn(`Plan matching for ${athlete.id} skipped:`, matchError);
        }

        // New activities can move a PR bucket, the cumulative-distance total,
        // or the run streak — all evaluated in TypeScript (not SQL), so this
        // is "instant enough" right after sync instead of a DB trigger. Never
        // let a badge-check failure break the sync itself.
        if (synced > 0) {
          try {
            await checkAndAwardBadges(athlete.id, { privateCard: storedPrivate > 0, ...(quiet ? { quiet } : {}) });
          } catch (badgeError) {
            console.warn(`Badge check for ${athlete.id} skipped:`, badgeError);
          }
          // A record this sync just broke: push + the in-app sheet (lib/prs/new-record-alert.ts).
          try {
            if (!quiet) await notifyNewRecords(athlete.id);
          } catch (recordError) {
            console.warn(`New-record check for ${athlete.id} skipped:`, recordError);
          }
          try {
            await checkAndAwardChallenges(athlete.id, { privateCard: storedPrivate > 0, ...(quiet ? { quiet } : {}) });
          } catch (challengeError) {
            console.warn(`Challenge check for ${athlete.id} skipped:`, challengeError);
          }
        }

        totalSynced += synced;
        results.push({
          athleteId: athlete.id,
          name: athlete.name,
          synced,
          fetched: activities.length,
          runs: runActivities.length,
          ...(strengthInserted ? { strength: strengthInserted } : {}),
          routesAdded,
          planMatches,
          ...(skippedDistanceless ? { skippedDistanceless } : {}),
          ...(skippedPrivate ? { skippedPrivate } : {}),
          ...(rateLimited ? { rateLimited: true } : {}),
          ...(insertErrors.length
            ? { error: `${insertErrors.length} insert failures: ${insertErrors[0]}` }
            : {}),
          ...(filledProfile.length ? { profileFilled: filledProfile } : {}),
        });
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        // StravaApiError carries `status`, so a 401 on the activity list — an
        // access token revoked between refresh and use — is recognised here too.
        const authFailed = looksLikeAuthFailure(e);
        if (authFailed) await markProviderAuthFailed(supabase, athlete.id, 'strava');
        // R12: this was the only record of the failure, and the webhook and the poll
        // discard the response body — a 429 or a 5xx here left no trace anywhere.
        console.error('Strava sync failed for athlete', athlete.id, { status: (e as { status?: unknown } | null)?.status ?? null, authFailed }, message);
        results.push({ athleteId: athlete.id, name: athlete.name, synced: 0, ...(authFailed ? { authFailed: true } : {}), ...((e as { status?: unknown } | null)?.status === 429 ? { rateLimited: true } : {}), error: message });
      }
    }

    // recentEnriched / backfilled are club-wide budgets, so they belong on the
    // envelope rather than per athlete. `backfilled` hitting its cap is how you
    // know the lap backlog is still draining.
    return NextResponse.json({
      synced: totalSynced,
      recentEnriched,
      backfilled,
      results,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Sync failed';
    console.error('Strava sync error:', error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * PATCH /api/strava/sync-activities[?job=routes|laps][?athleteId=…][&maxPages=…][&budget=…]
 *
 * Staff-only manual trigger for the two repair passes — the counterpart the
 * Garmin backfill's own comment asks for ("Those rows need Strava's own
 * polyline, not this endpoint"). `athleteId` scopes either job to a single
 * athlete, which is what you want for a first cautious run; omitting it repairs
 * everyone's rows.
 *
 * `job` defaults to `routes`, which is what this endpoint did when it was the
 * only job — so an existing call keeps working unchanged. `job=laps` is the
 * budgeted pass; `budget` raises it above the cron's 3 (capped in
 * backfillStravaLaps) for when you want to drain faster than the schedule will
 * and are watching the rate limit yourself.
 *
 * See backfillStravaRoutes and backfillStravaLaps for what each does and what
 * each costs — they are not comparable, which is why only one has a budget.
 */
export async function PATCH(request: Request) {
  try {
    // Staff-only. Cheap is not free: this walks every Strava athlete's history
    // and writes to their activity rows.
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);

    if (searchParams.get('job') === 'laps') {
      const laps = await backfillStravaLaps(createServerClient(), {
        athleteId: searchParams.get('athleteId'),
        budget: Number(searchParams.get('budget')) || undefined,
      });
      return NextResponse.json(
        laps.attempted === 0
          ? { ...laps, message: 'No Strava runs are missing laps' }
          : laps,
      );
    }

    const result = await backfillStravaRoutes(createServerClient(), {
      athleteId: searchParams.get('athleteId'),
      maxPages: Number(searchParams.get('maxPages')) || undefined,
      // Re-asks Strava about runs already recorded as having no route. Off by
      // default — that is the answer that keeps the cron free.
      includeCleared: searchParams.get('includeCleared') === '1',
    });

    return NextResponse.json(
      result.targets === 0
        ? { ...result, message: 'No Strava runs are missing geometry' }
        : result,
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Route backfill failed';
    console.error('Strava route backfill error:', error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
