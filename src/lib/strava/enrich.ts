/**
 * Strava activity enrichment: laps (or per-km splits), GPS points and a GPX
 * file for one `athlete_activities` row. Shared by the Strava sync and the
 * run chat, which enriches on demand when it opens an activity that the sync
 * has not reached yet.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { decrypt, encrypt } from '@/lib/encryption';
import { ensureGpxBucket, GPX_BUCKET, gpxRef } from './gpx-store';
import { youthGpsStoreWithheld } from '@/lib/youth/no-gps-store';
import {
  StravaClient,
  hasUsefulLaps,
  refreshStravaTokenResult,
  splitsToLaps,
  streamsToGpsPoints,
  streamsToGpx,
  stravaErrorStatus,
  tokenNeedsRefresh,
  type StravaLap,
  type StravaStreams,
  type StravaTokens,
} from './client';


export function isMissingColumnError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  return (
    error.code === '42703' ||
    error.code === 'PGRST204' ||
    /does not exist|schema cache/i.test(error.message || '')
  );
}

/** Why getValidStravaToken came back empty; see StravaRefreshResult. */
export interface StravaTokenFailure {
  /** Strava refused the refresh token: the member has to reconnect. False = try again later. */
  refused: boolean;
  status: number | null;
}

/**
 * Access token for an athlete, refreshing (and persisting) when close to expiry.
 *
 * `onFailure` (optional) learns why it returned null, so a caller can tell a dead
 * credential from a Strava blip instead of telling the member to reconnect after a 503.
 *
 * Refresh race: the webhook, the poll and the app-open sync can refresh the same
 * athlete at once. Strava rotates the refresh token, so the loser's exchange is
 * refused with a token the winner has already replaced and stored. Before
 * reporting a refusal, the row is read once more: a different, unexpired
 * credential there is the winner's, and is used instead.
 */
export async function getValidStravaToken(
  supabase: SupabaseClient,
  athleteId: string,
  auth: StravaTokens,
  onFailure?: (failure: StravaTokenFailure) => void,
): Promise<string | null> {
  if (!tokenNeedsRefresh(auth.expires_at)) return auth.access_token;

  const result = await refreshStravaTokenResult(auth.refresh_token);
  if (!result.ok) {
    if (result.refused) {
      const winner = await rereadRotatedStravaToken(supabase, athleteId, auth);
      if (winner) return winner;
    }
    onFailure?.({ refused: result.refused, status: result.status });
    return null;
  }
  const refreshed = result.tokens;

  const next: StravaTokens = {
    ...refreshed,
    athlete_id: auth.athlete_id || refreshed.athlete_id,
    ...(auth.own_link_of ? { own_link_of: auth.own_link_of } : {}),
  };
  const written = await supabase.from('athletes').update({ strava_auth: encrypt(next) }).eq('id', athleteId);
  const writeError = (written as { error?: { code?: string } | null } | null | undefined)?.error;
  if (writeError) {
    // Strava has rotated the refresh token; if this write is lost, the next refresh
    // sends the old one and the member is told to reconnect. Never the token itself.
    console.error('[strava-tokens] refreshed token not stored', { athleteId, code: writeError.code ?? null });
  }
  return next.access_token;
}

/** Another request's freshly stored token, when the row moved on since `auth` was read. */
async function rereadRotatedStravaToken(
  supabase: SupabaseClient,
  athleteId: string,
  auth: StravaTokens,
): Promise<string | null> {
  try {
    const { data } = await supabase.from('athletes').select('strava_auth').eq('id', athleteId).maybeSingle();
    const raw = (data as { strava_auth?: unknown } | null)?.strava_auth;
    if (typeof raw !== 'string' || !raw) return null;
    const stored = decrypt(raw) as StravaTokens | null;
    if (!stored?.access_token || stored.refresh_token === auth.refresh_token) return null;
    return tokenNeedsRefresh(stored.expires_at) ? null : stored.access_token;
  } catch {
    return null;
  }
}

export interface EnrichTarget {
  athleteId: string;
  stravaActivityId: number;
  activityName: string;
  startTimeLocal: string;
  /** athlete_activities.id when known; otherwise matched by strava_activity_id. */
  rowId: string | null;
  /** Strava answered 429 to one of the requests: the caller asks nothing more. */
  onRateLimited?: () => void;
}

/**
 * Whether an already-stored row still wants Strava's laps/streams written onto it.
 *
 * Lives here rather than inline in the sync route because what it protects is not
 * obvious from the call site, and a route file can't export a helper for a test to
 * reach (Next rejects any export that isn't an HTTP method).
 *
 * Two independent reasons to say no:
 *
 *  - **It was already enriched.** Non-null `laps` plus a `strava_gpx_url` means the
 *    work is done; enrichment stores `[]` for a run Strava has no laps for, exactly
 *    so "asked and got nothing" is distinguishable from "never asked".
 *  - **It is no longer Strava's row.** garmin/sync-activities upgrades a Strava row
 *    in place when Garmin turns out to have the same run, and it deliberately keeps
 *    `strava_activity_id` so the sync's own existence check still recognises the run
 *    and doesn't insert a second copy. But enrichment writes `laps: <Strava laps>`,
 *    which on an upgraded row replaces laps carrying `wktStepIndex` with laps
 *    carrying none — undoing the upgrade and taking the watch-step verdict with it,
 *    silently, on the next sync.
 *
 * "No longer Strava's" is read from `source` (case/whitespace-insensitive) AND from
 * `garmin_activity_id`: a positive value there is a real Garmin id.
 *
 * `hasGpxColumn` is false on a pre-migration-051 database, where `strava_gpx_url`
 * can't be read at all and so can't be part of the answer.
 */
export function needsStravaEnrich(
  row: {
    source?: string | null;
    laps?: unknown;
    strava_gpx_url?: string | null;
    garmin_activity_id?: number | string | null;
  },
  hasGpxColumn: boolean,
): boolean {
  // Only the Strava sync ever sets `strava_activity_id`, so a row that has one and
  // no source is Strava's from before the column was populated — not an upgrade.
  // Compared trimmed and lowercased: a 'Strava' or 'strava ' row is still Strava's,
  // and a 'Garmin' row is still not. Any other value, '' included, is refused.
  const source = row.source == null ? 'strava' : String(row.source).trim().toLowerCase();
  if (source !== 'strava') return false;
  // A POSITIVE garmin_activity_id is Garmin's own id: the Strava sync stores the
  // negated Strava id there (the column is NOT NULL), and the upgrade writes the
  // real one. So a row carrying one is Garmin's copy even if `source` still says
  // 'strava' (a partial write, a hand edit) — enriching it would overwrite its
  // watch-step laps.
  if (Number(row.garmin_activity_id) > 0) return false;
  return row.laps == null || (hasGpxColumn && !row.strava_gpx_url);
}

/**
 * Fetch laps/streams from Strava and store them on the activity row.
 * Resolves to the stored lap count, or null when enrichment failed.
 */
export async function enrichStravaActivity(
  supabase: SupabaseClient,
  client: StravaClient,
  target: EnrichTarget,
): Promise<number | null> {
  const { athleteId, stravaActivityId, activityName, startTimeLocal, rowId } = target;
  const note = (e: unknown) => { if (stravaErrorStatus(e) === 429) target.onRateLimited?.(); };
  try {
    // The detail endpoint is the only place Strava returns `calories` and the
    // athlete's own `description`. The activity list the sync pages through
    // carries neither — which is why every Strava run has landed in the feed with
    // an empty calories chip and no caption, while the card has always had a place
    // to draw both.
    //
    // It is fetched unconditionally now rather than only as the splits fallback
    // below. That is one extra request per enriched activity in the case where the
    // watch did send laps, against a budget of 25 enrichments per sync run
    // (RECENT_ENRICH_LIMIT + BACKFILL_ENRICH_LIMIT in the sync route) — so at most
    // 25 calls, well inside Strava's 100-per-15-minutes. The alternative is
    // fetching it for the splits and then throwing away two fields that are
    // already in the response.
    const detail = await client.getActivity(stravaActivityId).catch((detailErr) => {
      note(detailErr);
      console.warn(`Strava detail for ${stravaActivityId} unavailable:`, detailErr);
      return null;
    });

    let laps = await client.getActivityLaps(stravaActivityId).catch((e) => { note(e); return [] as StravaLap[]; });
    if (!hasUsefulLaps(laps)) {
      // No laps on the watch — fall back to Strava's own per-km splits so the
      // actuals card still shows a breakdown instead of one big block.
      const fromSplits = splitsToLaps(detail?.splits_metric);
      if (fromSplits.length) laps = fromSplits;
    }

    // A run recorded with no track at all (treadmill, a manual entry) has no
    // streams, and Strava answers 404 for them. That used to throw out of here,
    // discard the laps and the detail fetched above, and leave `laps` null, so
    // the laps backfill picked the same run again on every sync, forever (seen
    // 2026-10-10: one activity retried every 5-15 minutes all day). A 404 here
    // is an answer: "no streams". Anything else still fails the enrichment.
    const streams: StravaStreams = await client.getActivityStreams(stravaActivityId).catch((streamErr) => {
      if (stravaErrorStatus(streamErr) === 404) return {} as StravaStreams;
      throw streamErr;
    });
    // S5 (flag `youth_no_gps_store`, off): a U21 youth's run gets no trace and no GPX file (lib/youth/no-gps-store.ts).
    const noGps = await youthGpsStoreWithheld(supabase, athleteId);
    const gps_points = noGps ? [] : streamsToGpsPoints(streams);

    // The GPX file only when there is a track to put in it.
    let strava_gpx_url: string | null = null;
    if (!noGps && streams.latlng?.data?.length) {
      const gpx = streamsToGpx(streams, {
        name: activityName,
        startTimeIso: new Date(startTimeLocal).toISOString(),
        activityId: stravaActivityId,
      });
      // The private bucket, and a reference on the row — never a public link (gpx-store).
      await ensureGpxBucket(supabase);
      const gpxPath = `${athleteId}/${stravaActivityId}.gpx`;
      const { error: gpxError } = await supabase.storage
        .from(GPX_BUCKET)
        .upload(gpxPath, Buffer.from(gpx, 'utf8'), {
          contentType: 'application/gpx+xml',
          upsert: true,
        });
      if (!gpxError) strava_gpx_url = gpxRef(gpxPath);
    }

    // `[]` (not null) when Strava has nothing, so callers know the run was
    // already looked at and do not burn API calls re-enriching it.
    const storedLaps = laps?.length ? laps : [];
    const corePatch: Record<string, unknown> = { laps: storedLaps };
    // Only when Strava actually reported one: the sync's insert writes
    // `a.calories || null` from the list response, which is always null, and
    // writing null back here would be indistinguishable from having asked.
    if (detail?.calories) corePatch.calories = Math.round(detail.calories);
    // Geometry is upgrade-only. Streams are the richer source — thousands of
    // points carrying time and elevation — but they are not always there: an
    // activity uploaded without a GPS track comes back with no latlng stream.
    // This used to write `null` in that case, which would now erase the route
    // the sync decoded from the activity list's summary polyline and re-fire
    // migration 047's trigger to null out route_preview with it. The feed card
    // would lose a map it was drawing a moment ago. So only touch these two
    // columns when a real route came back; being honest about a genuinely
    // routeless run is the sync's job, and it has the summary polyline to
    // decide with.
    if (gps_points.length) {
      corePatch.gps_points = gps_points;
      corePatch.has_polyline = true;
    }
    const patch: Record<string, unknown> = {
      ...corePatch,
      ...(strava_gpx_url ? { strava_gpx_url } : {}),
      // Keep streams compact — drop latlng (already in gps_points) if huge
      strava_streams: {
        time: streams.time?.data?.length ?? 0,
        heartrate: streams.heartrate?.data?.length ?? 0,
        altitude: streams.altitude?.data?.length ?? 0,
        has_latlng: !!streams.latlng?.data?.length,
      },
    };

    const applyPatch = (values: Record<string, unknown>) => {
      const query = supabase.from('athlete_activities').update(values);
      return rowId
        ? query.eq('id', rowId)
        : query.eq('strava_activity_id', stravaActivityId).eq('athlete_id', athleteId);
    };

    let { error } = await applyPatch(patch);
    if (error && isMissingColumnError(error)) {
      // Migration 051 (strava_gpx_url / strava_streams) not applied yet —
      // laps and the route are what the run chat needs; store those anyway.
      ({ error } = await applyPatch(corePatch));
    }
    if (error) {
      console.warn(`enrichStravaActivity ${stravaActivityId} update failed:`, error.message);
      return null;
    }

    const caption = detail?.description?.trim();
    if (caption) await applyStravaCaption(supabase, { athleteId, stravaActivityId, rowId, caption });

    return storedLaps.length;
  } catch (err) {
    note(err);
    console.warn(`enrichStravaActivity ${stravaActivityId} failed:`, err);
    return null;
  }
}

/** Same ceiling the share sheet and POST /api/feed/posts enforce on a caption. */
const MAX_CAPTION = 5000;

/**
 * Puts the athlete's Strava caption on the run's feed card.
 *
 * `athlete_activities` has no description column and this phase adds no
 * migrations — but `feed_items.body` already *is* this field. It is what the share
 * sheet writes, what the projection ships, and what FeedCard renders. So a run
 * described on Strava now reads in the feed exactly as if it had been captioned
 * from inside the app, and "5×1000 עם המקבצת" stops being lost on the way in.
 *
 * Only ever fills a NULL body, so a caption the member typed here (or edited via
 * PATCH /api/feed/items/[id]) always wins. Every enrichment path is gated on
 * `laps == null` and enrichment writes `[]` when Strava has none, so this runs at
 * most once per run — a caption the member deliberately cleared does not come back.
 *
 * `payload` is deliberately not touched: it carries `hiddenFields`, and merging it
 * from here would be a way to lose a stat the athlete chose to hide.
 */
async function applyStravaCaption(
  supabase: SupabaseClient,
  target: { athleteId: string; stravaActivityId: number; rowId: string | null; caption: string },
): Promise<void> {
  let activityId = target.rowId;
  if (!activityId) {
    const { data } = await supabase
      .from('athlete_activities')
      .select('id')
      .eq('athlete_id', target.athleteId)
      .eq('strava_activity_id', target.stravaActivityId)
      .maybeSingle();
    activityId = (data?.id as string | undefined) ?? null;
  }
  if (!activityId) return;

  const { error } = await supabase
    .from('feed_items')
    .update({ body: target.caption.slice(0, MAX_CAPTION) })
    .eq('activity_id', activityId)
    .is('body', null);
  if (error) {
    console.warn(`Strava caption for activity ${activityId} not stored:`, error.message);
  }
}

/**
 * On-demand enrichment for a single activity row (run chat opening a Strava
 * run the hourly sync has not reached). Resolves true when laps were stored.
 */
export async function enrichActivityRowFromStrava(
  supabase: SupabaseClient,
  activity: {
    id: string;
    athlete_id?: string | null;
    strava_activity_id?: number | null;
    activity_name?: string | null;
    start_time?: string | null;
  },
): Promise<boolean> {
  if (!activity.strava_activity_id) return false;

  let athleteId = activity.athlete_id ?? null;
  if (!athleteId) {
    const { data } = await supabase
      .from('athlete_activities')
      .select('athlete_id')
      .eq('id', activity.id)
      .maybeSingle();
    athleteId = (data?.athlete_id as string | undefined) ?? null;
  }
  if (!athleteId) return false;

  const { data: athlete } = await supabase
    .from('athletes')
    .select('strava_auth')
    .eq('id', athleteId)
    .maybeSingle();
  if (!athlete?.strava_auth) return false;

  const auth = decrypt(athlete.strava_auth as string) as StravaTokens;
  const token = await getValidStravaToken(supabase, athleteId, auth);
  if (!token) return false;

  const stored = await enrichStravaActivity(supabase, new StravaClient(token), {
    athleteId,
    stravaActivityId: activity.strava_activity_id,
    activityName: activity.activity_name || 'Run',
    startTimeLocal: activity.start_time || new Date().toISOString(),
    rowId: activity.id,
  });
  return stored !== null;
}
