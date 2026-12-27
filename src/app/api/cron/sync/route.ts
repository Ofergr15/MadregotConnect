import { monitorCron } from '@/lib/sentry/cron';
import { NextResponse } from 'next/server';
import { runSyncRequest as garminSync } from '../../garmin/sync-activities/route';
import { runStravaSyncRequest as stravaSync } from '../../strava/sync-activities/route';
import { stravaPollSlice, stravaPollTick } from '@/lib/strava/poll-rotation';
import { BOTH_MIN_MS, pollBothProviders } from '@/lib/strava/poll-both';
import { snapshotWeeklyKm } from '@/lib/weekly-snapshots';
import { backfillStravaLaps } from '@/lib/strava/backfill-laps';
import { backfillStravaRoutes } from '@/lib/strava/backfill-routes';
import { runScheduledHistoryBackfill } from '@/lib/garmin/history-schedule';
import { refreshStaleStravaAvatars } from '@/lib/strava/avatar-refresh';
import { createServerClient } from '@/lib/supabase/server';
import { israelNow } from '@/lib/utils';
import { cronPaused } from '@/lib/cron-pause';
import { cronAuthDenied } from '@/lib/cron/auth';
import { withCronLock } from '@/lib/cron/lock';

// Give the sync enough time to walk every athlete (Pro plan allows up to 300s).
export const maxDuration = 300;

/** The tick stops starting work this long after it began, 20 s inside the ceiling. */
export const TICK_DEADLINE_MS = 280_000;
/** Kept back from the Garmin pass for what follows it: the snapshot and one bonus pass. */
const AFTER_GARMIN_RESERVE_MS = 45_000;
/** A bonus (history-repair) pass starts only with at least this much left. */
export const BONUS_MIN_MS = 40_000;
export const dynamic = 'force-dynamic';

/**
 * Lease on the overlap lock (lib/cron/lock). Longer than maxDuration (300 s), so a
 * live tick never outlives it; short enough that a tick the platform killed frees
 * it by the next-but-one tick.
 */
export const SYNC_LOCK_TTL_SECONDS = 330;

// Runs every 5 minutes, but only during Israeli waking hours — nobody uploads a
// run at 03:00, and each pass costs a Garmin round trip per athlete.
export const FIRST_HOUR = 5;   // 05:00 Israel — the club's earliest runs start ~05:00
export const LAST_HOUR = 23;   // exclusive, so the last pass is 22:55

/**
 * Whether an Israeli wall-clock hour is inside the sync window.
 *
 * Exported and pure so the skip branch is actually testable — live, it can only
 * be observed before 05:00 or after 23:00 Israel, and Vercel keeps no historical
 * logs to check it after the fact.
 */
export function isWithinSyncWindow(hour: number): boolean {
  return hour >= FIRST_HOUR && hour < LAST_HOUR;
}

/**
 * Scheduled server-side activity sync — Garmin, a rationed Strava poll, plus two
 * Strava repair passes (routes, and laps on a per-tick budget).
 *
 * The Strava poll was dropped on 2026-08-28 and is back, narrowed. Its original
 * reasons were sound at the time: Garmin is the richer source — polyline, cadence,
 * VO2max, stride length, laps and RPE, none of which the Strava path stored — and
 * the broadcast Strava sync filtered on data_source='strava', matched no one, and
 * returned synced:0 with a green checkmark, which is what hid the broken
 * notifications for so long. What has changed is that three athletes now have
 * Strava and no Garmin, so the pass below is the only scheduled thing that can
 * see their runs at all; it polls those three and nobody else. See
 * lib/strava/poll-rotation for the rationing and the arithmetic behind it.
 *
 * `backfillStravaRoutes` (added 2026-09-04) is not that poll. It fetches no
 * activity a row does not already exist for, and it retires the premise of the
 * paragraph above — "the only Strava rows belong to two of Ofer's own accounts"
 * stopped being true: there are 170 Strava runs with no stored route, 154 of them
 * one athlete's, and 112 of them advertising `has_polyline` with nothing to draw.
 *
 * It belongs on a schedule rather than only behind the staff PATCH because the
 * sync path that would otherwise repair a row runs *solely* when that athlete
 * personally opens the app — and for an athlete whose data_source is 'garmin' but
 * who has Strava rows, never at all. Leaving it manual means the backlog waits on
 * one person's next login.
 *
 * The cost is why this is safe here: the route comes off the activity list, so a
 * repair is a few page requests per athlete however many rows it fixes, and once
 * the backlog is drained one indexed query returns no rows and no Strava call is
 * made at all. It fixes the gap, then goes quiet.
 *
 * Auth: Vercel attaches `Authorization: Bearer <CRON_SECRET>` when set.
 */
/**
 * One tick of the Strava fallback poll.
 *
 * Deliberately narrow: only athletes with `strava_auth` and NO `garmin_auth`.
 * Everybody else is already polled every five minutes by the Garmin pass above —
 * its broadcast query takes every athlete with a Garmin token whatever their
 * `data_source` says — and cross-source dedup handles a run that reaches both.
 * Widening this to all fourteen Strava athletes would spend the club's shared
 * quota re-asking a question that has already been answered. What that leaves out, a
 * run recorded in Strava alone, has its own slower pass: lib/strava/poll-both.
 *
 * Per-athlete, not the broadcast path, because the broadcast path syncs every
 * `data_source='strava'` athlete in one call and there is no way to ration it.
 */
/** What one pass of the tick reports: its result, the error it threw, or null (skipped / nothing to do). */
type Pass<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>> | { error: string; synced?: undefined } | null;

async function pollStravaOnlyAthletes() {
  const supabase = createServerClient();
  const { data, error } = await supabase
    .from('athletes')
    .select('id')
    .not('strava_auth', 'is', null)
    .is('garmin_auth', null)
    .returns<Array<{ id: string }>>();
  if (error) throw error;

  // Sorted so the rotation is stable between ticks — PostgREST makes no promise
  // about row order, and an order that changes reshuffles whose turn it is.
  const ids = (data || []).map((a) => a.id).sort();
  const due = stravaPollSlice(ids, stravaPollTick());
  if (due.length === 0) return null;

  let synced = 0;
  let rateLimited = false;
  const results: Array<{ athleteId: string; synced?: number; error?: string }> = [];
  for (const athleteId of due) {
    try {
      const body = await stravaSync(
        new Request('http://internal/cron', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ athleteId, recentOnly: true }),
        }),
      ).then((r) => r.json());
      synced += body?.synced || 0;
      results.push({ athleteId, synced: body?.synced || 0 });
      // The limit is the whole app's: another member's request would only be refused too.
      if (body?.results?.[0]?.rateLimited) { rateLimited = true; break; }
    } catch (e: any) {
      // One athlete's dead token must not cost the others their poll.
      results.push({ athleteId, error: String(e?.message || e) });
    }
  }
  return { candidates: ids.length, polled: results.length, synced, results, ...(rateLimited ? { rateLimited } : {}) };
}

async function runSync(request: Request) {
  if (await cronPaused()) return NextResponse.json({ paused: true });
  const denied = cronAuthDenied(request);
  if (denied) return denied;

  // Vercel crons fire on a fixed UTC schedule while Israel shifts between UTC+2
  // and UTC+3, so vercel.json deliberately spans an hour wider than intended on
  // each side and the real window is enforced here in Israeli wall-clock. A
  // manual POST/GET is exempt so the endpoint stays usable for a forced sync.
  const isVercelCron = request.headers.get('user-agent')?.includes('vercel-cron') ?? false;
  const { hour } = israelNow();
  if (isVercelCron && !isWithinSyncWindow(hour)) {
    return NextResponse.json({ ok: true, skipped: `${hour}:00 Israel is outside ${FIRST_HOUR}:00-${LAST_HOUR}:00` });
  }

  // No two syncs at once: a tick that ran long (or a manual forced sync) would
  // otherwise race the next one over the same athletes' tokens and Strava quota.
  const outcome = await withCronLock('sync', SYNC_LOCK_TTL_SECONDS, syncPasses);
  if (!outcome.ran) return NextResponse.json({ ok: true, skipped: 'another sync is still running' });
  return outcome.value;
}

async function syncPasses() {
  const budgetBody = (budgetMs: number) =>
    new Request('http://internal/cron', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ budgetMs }),
    });

  // The athletes the Garmin pass cannot reach: Strava connected, no Garmin token,
  // so its loop skips them and nothing scheduled ever asks Strava whether they
  // ran. See lib/strava/poll-rotation for why this is a rationed rotation and not
  // simply "sync everyone" — and for why the webhook, when healthy, makes every
  // one of these polls find nothing, which is the outcome we want.
  //
  // FIRST, and deliberately so. It used to sit after the Garmin pass, where it
  // never executed even once: the Garmin pass had grown to ~304 s against this
  // function's 300 s ceiling, so the platform killed the invocation before this
  // line was reached, on every tick, for as long as the poll had existed. The
  // symptom was the very report the poll was written to fix (528e04a8) staying
  // open — measured 2026-09-13, two of the three Strava-only athletes had not been
  // polled in nineteen hours. The Garmin pass now has its own budget
  // (BROADCAST_BUDGET_MS) so it cannot exhaust the ceiling again, but ordering
  // matters independently of that: this poll is two athletes and a few seconds,
  // and nothing that cheap should be hostage to the longest pass in the tick.
  // ONE deadline for the whole tick. The Garmin pass had its own 210 s, counted from
  // ITS start, so the Strava poll before it and the bonus passes after it could
  // still carry the tick past the 300 s ceiling: 18 timeouts (504) in 48 h on
  // 2026-10-11..13, six of them in the 05:00 hour, each one losing whatever came
  // after the kill — the weekly km snapshot included.
  const deadline = Date.now() + TICK_DEADLINE_MS;
  const left = () => deadline - Date.now();

  let stravaPoll: Pass<typeof pollStravaOnlyAthletes> = null;
  try {
    stravaPoll = await pollStravaOnlyAthletes();
  } catch (e: any) {
    stravaPoll = { error: String(e?.message || e) };
  }

  // The sync answers with its JSON body; only `synced` is read here, the rest is logged.
  let garmin: { synced?: number; error?: string; [key: string]: unknown };
  try {
    garmin = await garminSync(budgetBody(Math.max(30_000, left() - AFTER_GARMIN_RESERVE_MS))).then((r) => r.json());
  } catch (e: any) {
    garmin = { error: String(e?.message || e) };
  }

  // Straight after the sync it summarises: cheap, and what the leaderboard reads.
  // It used to come last, behind three backlog passes, so a tick that ran out of
  // time lost it first.
  let snapshot: Pass<typeof snapshotWeeklyKm> = null;
  try {
    snapshot = await snapshotWeeklyKm(1);
  } catch (e: any) {
    snapshot = { error: String(e?.message || e) };
  }

  // Members with both providers, one at most (lib/strava/poll-both; club switch, off).
  // After Garmin, so a watch run is normally stored from Garmin before its Strava copy is
  // seen; after the Strava-only poll, which it must never cost a request.
  let limited = !!(stravaPoll && 'rateLimited' in stravaPoll && stravaPoll.rateLimited);
  let stravaBoth: Pass<typeof pollBothProviders> = null;
  if (!limited && left() >= BOTH_MIN_MS) {
    try {
      stravaBoth = await pollBothProviders(createServerClient(), stravaSync);
    } catch (e: any) {
      stravaBoth = { error: String(e?.message || e) };
    }
    limited = !!(stravaBoth && 'rateLimited' in stravaBoth && stravaBoth.rateLimited);
  }

  const totalSynced = (garmin?.synced || 0) + (stravaPoll?.synced || 0) + (stravaBoth?.synced || 0);

  // Once a day, members' Strava photos whose stored URL stopped loading (a photo
  // changed on Strava). Here, ahead of the history passes: last in line it never ran —
  // they spend the tick and the bonus budget was always gone. A few HEADs, once a day.
  // See lib/strava/avatar-refresh.
  let stravaAvatars: Pass<typeof refreshStaleStravaAvatars> = null;
  try {
    stravaAvatars = await refreshStaleStravaAvatars(createServerClient());
  } catch (e: any) {
    stravaAvatars = { error: String(e?.message || e) };
  }


  // The three passes below repair HISTORY; each waits for the next tick rather
  // than start with too little time left to finish. The two that ask Strava also wait
  // when it has just answered 429.
  const bonusSkipped: string[] = [];

  // Never let the Strava repair break the Garmin sync — it is a bonus pass over
  // history, and a Strava outage or a revoked token must not cost the club its
  // scheduled Garmin sync.
  let stravaRoutes: Pass<typeof backfillStravaRoutes> = null;
  if (limited || left() < BONUS_MIN_MS) bonusSkipped.push('stravaRoutes');
  else try {
    const result = await backfillStravaRoutes(createServerClient());
    // Stay silent on the overwhelmingly common drained case, so a non-zero
    // `stravaRoutes` in the logs always means something actually happened.
    stravaRoutes = result.targets > 0 ? result : null;
  } catch (e: any) {
    stravaRoutes = { error: String(e?.message || e) };
  }

  // Same reachability gap as the routes above, but laps cost 2-3 Strava requests
  // per row and cannot be batched, so this one takes a few rows a tick instead of
  // the whole backlog — ~170 rows drained over about five hours of the window,
  // then silent. Isolated for the same reason: a bonus pass over history must not
  // cost the club its Garmin sync.
  let stravaLaps: Pass<typeof backfillStravaLaps> = null;
  if (limited || left() < BONUS_MIN_MS) bonusSkipped.push('stravaLaps');
  else try {
    const result = await backfillStravaLaps(createServerClient());
    // Silent on the drained case, so a non-null value in the logs always means
    // the pass did something. `pending` is the number worth watching: it should
    // fall by roughly the budget every tick, and a flat `pending` with a rising
    // `failed` means the queue is stuck rather than draining.
    stravaLaps = result.attempted > 0 ? result : null;
  } catch (e: any) {
    stravaLaps = { error: String(e?.message || e) };
  }

  // The one pass here that walks BACKWARDS: Garmin history from before the day
  // each athlete connected. It was resumable but manual — a human had to read
  // `nextPage` out of one response and hand it to the next — so it never got past
  // the first few pages for anyone. One athlete, two pages a tick, cursor kept in
  // app_settings; null once the club is drained. See lib/garmin/history-schedule.
  //
  // Last of the bonus passes, and isolated like them: it shares the club's single
  // Garmin credential with the sync above, and repairing months-old history must
  // never cost today's run its sync.
  let garminHistory: Pass<typeof runScheduledHistoryBackfill> = null;
  if (left() < BONUS_MIN_MS) bonusSkipped.push('garminHistory');
  else try {
    garminHistory = await runScheduledHistoryBackfill(createServerClient());
  } catch (e: any) {
    garminHistory = { error: String(e?.message || e) };
  }

  const skipped = bonusSkipped.length ? bonusSkipped : undefined;
  console.log('[cron/sync] done', { totalSynced, garmin, stravaPoll, stravaBoth, stravaRoutes, stravaLaps, garminHistory, stravaAvatars, snapshot, skipped });

  return NextResponse.json({ ok: true, totalSynced, garmin, stravaPoll, stravaBoth, stravaRoutes, stravaLaps, garminHistory, stravaAvatars, snapshot, skipped });
}

export const GET = monitorCron('/api/cron/sync', runSync);

export const POST = monitorCron('/api/cron/sync', runSync);
