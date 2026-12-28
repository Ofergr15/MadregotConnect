import { errorCode } from '@/lib/errors/swallowed';
import { keyed } from '@/lib/join-flow/limits';
import { omitStoredGps, youthGpsStoreGuard } from '@/lib/youth/no-gps-store';
import { workoutTitleOf } from '@/lib/run-analysis/workout';
import { isGarminStrength } from '@/lib/activities/kinds';
import { isRunType } from '@/lib/activities/sport';
import { syncGarminStrength } from '@/lib/activities/strength-sync';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { HIDDEN_NAME, OPEN, waitingView } from '@/lib/admin/not-let-in';
import { persistRefreshedGarminTokens, persistRefreshedGarminTokensForAll } from '@/lib/garmin/persist-tokens';
import { GarminClient } from '@/lib/garmin/client';
import { garminBrakeRemaining, reportGarminAuthFailure, errorStatus } from '@/lib/garmin/auth-guard';
import { heldLast, holdBack, isHeld, readSyncHolds, releaseHold } from '@/lib/garmin/sync-hold';
import { statusFromError } from '@/lib/outbound/gateway';
import { COACH_ID } from '@/lib/constants';
import { activityLocalDateStr } from '@/lib/utils';
import { notifyAthlete, notifyTeammatesOfActivity } from '@/lib/push';
import { activitySyncedCopy } from '@/lib/notifications/copy';
import { checkAndAwardBadges } from '@/lib/badges/award-engine';
import { notifyNewRecords } from '@/lib/prs/new-record-alert';
import { checkAndAwardChallenges } from '@/lib/challenges/engine';
import { checkShoeAlert } from '@/lib/shoes';
import { notifyMainWorkoutFeedback } from '@/lib/post-workout';
import { matchAndAsk } from '@/lib/plans/match-then-ask';
import { dedupeSameSourceBatch, findCrossSourceDuplicate, twinVerdict, upgradePatch } from '@/lib/activity-dedup';
import { mapActivityDetail, type ActivityListFallback } from '@/lib/garmin/activity-detail';
import type { GarminAuth } from '@/lib/garmin/types';
import { isMissingColumn, withoutColumns } from '@/lib/supabase/schema-drift';
import { backfillGarminWorkoutIds } from '@/lib/garmin/workout-id-backfill';
import { lapsWorthStoring, narrowLaps } from '@/lib/garmin/laps';
import { narrowExecutedWorkout } from '@/lib/garmin/executed-workout';
import { saveActivityStream } from '@/lib/garmin/stream-store';
import { backfillActivityStreams } from '@/lib/garmin/stream-backfill';
import { backfillGarminHistory } from '@/lib/garmin/history-backfill';
import { requireCallerForAthlete, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { looksLikeAuthFailure, markProviderAuthFailed, markProviderSynced } from '@/lib/providers/health';
import { isAuthFailing, shouldAttemptGarmin } from '@/lib/garmin/auth-backoff';
import { fillMissingProfileFields, garminProfileFields } from '@/lib/providers/profile';
import { internalErrorBody } from '@/lib/api-error';

/** The athletes columns the broadcast/single sync selects (cols is a runtime string, so no inference). */
interface SyncAthleteRow {
  id: string;
  name: string;
  garmin_auth: GarminAuth | string | null;
  active_shoe_id?: string | null;
  gender?: string | null;
  birth_date?: string | null;
}

/** A GET row: athlete_activities columns plus the embedded athlete name. */
type ActivityFeedRow = Record<string, unknown> & { athletes?: { name?: string | null; approved?: boolean | null } | null };
type FeedRead = { data: ActivityFeedRow[] | null; error: { message: string } | null };

/** A row built for the athlete_activities upsert; the notify loop reads these three back. */
type ActivityInsertRow = Record<string, unknown> & { distance: number; start_time: string; duration: number };

/** A short one-way mark of a run's number, for the log: the same run has the same mark. Null without the server's key. */
const runMark = (activityId: unknown): string | null => {
  try { return keyed('run', String(activityId)).slice(0, 10); } catch { return null; }
};

export const dynamic = 'force-dynamic';

/**
 * Both handlers here walk rows making SERIAL Garmin requests, so neither fits the
 * platform default — and having no ceiling declared is not the same as having a
 * generous one: the request is then killed mid-flight with no error body, so the
 * caller sees a dead request and cannot tell a timeout from a bug. That is exactly
 * how the first Garmin history import failed.
 *
 * The PATCH backfills are the binding case: `?mode=stream` is 1-3 requests per row
 * and a 40-row batch is comfortably a minute of wall clock, so on the default the
 * function dies mid-batch — the rows it already wrote are kept (each is committed as
 * it goes), but `nextBefore` never comes back and the caller's cursor loop stalls on
 * the same batch forever.
 *
 * 300s is what `push-workouts` and `strava/sync-activities` use for the same reason:
 * a provider round trip per page, writes in batches, and a human watching.
 */
export const maxDuration = 300;

/**
 * How many Strava rows one sync may upgrade for one athlete. Sized against the
 * ceiling above: each upgrade is the same 2-4 serial Garmin calls a new run costs,
 * and the crons run hourly, so a Strava-only history of ~100 runs is repaired
 * within a day without any single request going near 300 s.
 */
const UPGRADES_PER_SYNC = 5;

/**
 * How many NEW runs one pass stores for one athlete, newest first (25.12). A new connection has up to 100 at once, at
 * 2-4 serial Garmin calls each: nothing was stored before all of them were built, so the function was killed at 300 s
 * with nothing kept, on every pass. Each run is stored as soon as it is built, and the next pass goes on.
 */
const NEW_RUNS_PER_SYNC = 5;

/** A run older than this tells nobody anything when it arrives (lib/push ANNOUNCE_WINDOW_MS, the same day). */
const RECENT_MS = 24 * 60 * 60 * 1000;
/** A new run older than this is not put on today's active shoe. */
const SHOE_MS = 7 * RECENT_MS;

/**
 * How long the broadcast (all-athletes) pass may spend before it bows out and
 * reports what it did not reach.
 *
 * Measured 2026-09-13: the pass costs ~19 s per athlete, so sixteen athletes is
 * ~304 s against a 300 s ceiling. It was therefore being killed by the platform
 * on every single tick — and a killed function returns no body at all, so the
 * caller cannot tell a timeout from a crash, and *everything the cron does after
 * this pass never happens*. That silently cost the club three things at once: the
 * Strava fallback poll (three athletes whose runs then arrived only when they
 * personally opened the app), the weekly km snapshot, and the last two athletes
 * of this very loop — Roy and Sahar had not been synced by a cron since 05:25.
 *
 * 210 s leaves ~90 s of the ceiling for the rest of the tick. The cost is that a
 * pass now covers roughly eleven of sixteen athletes, and the remainder waits for
 * the next tick — which is fine, and is why the query below is ordered
 * stalest-first: whoever this budget drops is first in line five minutes later.
 * A per-athlete request is exempt: one athlete is never near the ceiling, and a
 * human waiting on their own sync wants it finished, not rationed.
 */
const BROADCAST_BUDGET_MS = 210_000;

/**
 * The budget above is checked BETWEEN athletes, so one Garmin call that never
 * answers still ran the whole pass into the 300 s ceiling: on 2026-10-10 a run
 * logged "refreshOauth2Token start" and nothing after it until the platform
 * killed it (504), taking the Strava poll, the backfills and the km snapshot
 * behind it down too. The list call is where the token refresh happens, so it
 * gets its own limit: that athlete waits for the next tick, the rest go on.
 */
const GARMIN_CALL_TIMEOUT_MS = 45_000;

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * HTTP entry point. Anyone could previously trigger a full-club Garmin sync —
 * one unauthenticated POST per second was a free way to burn the club's Garmin
 * rate limit and push a feedback nudge at every athlete.
 *
 * The crons call `runSyncRequest` below directly instead of going through this
 * gate: they authenticate with CRON_SECRET at their own entry point, and an
 * in-process call has no session to present.
 */
/** Training Effect off the activity list item, when Garmin computed one. */
function trainingEffectOf(a: { aerobicTrainingEffect?: number | null; anaerobicTrainingEffect?: number | null; trainingEffectLabel?: string | null; activityTrainingLoad?: number | null }): { aerobic: number | null; anaerobic: number | null; label: string | null; load: number | null } | null {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
  const out = { aerobic: num(a.aerobicTrainingEffect), anaerobic: num(a.anaerobicTrainingEffect), label: typeof a.trainingEffectLabel === 'string' ? a.trainingEffectLabel : null, load: num(a.activityTrainingLoad) };
  return out.aerobic == null && out.anaerobic == null ? null : out;
}

export async function POST(request: Request) {
  // clone() because the body is read again inside runSyncRequest, and a Request
  // body can only be consumed once.
  const { athleteId } = await request.clone().json().catch(() => ({} as { athleteId?: string }));
  const { denied } = await requireCallerForAthlete(request, athleteId);
  if (denied) return denied;
  return runSyncRequest(request);
}

export async function runSyncRequest(request: Request) {
  try {
    // suppressPush: skip the inline post-workout feedback nudge. Used by the
    // morning workout-watch cron, which sends its own "new workout detected"
    // teaser instead — so the athlete gets one morning push, not two.
    const { athleteId, suppressPush, budgetMs } = await request.json().catch(() => ({}));
    // A caller with less than the whole ceiling left (cron/sync, after its Strava
    // poll) passes what it can spare; never more than this pass's own budget.
    const budget = typeof budgetMs === 'number' && budgetMs > 0 ? Math.min(budgetMs, BROADCAST_BUDGET_MS) : BROADCAST_BUDGET_MS;
    const supabase = createServerClient();
    // S5 (flag `youth_no_gps_store`, off): no GPS stored for a U21 youth's run (lib/youth/no-gps-store.ts).
    const noYouthGps = await youthGpsStoreGuard(supabase);

    // .returns<SyncAthleteRow[]>() — cols is a runtime string (not a literal), so Supabase
    // can't infer a field-shaped row type from it; that would otherwise fall
    // back to a useless generic error type instead of the athletes row shape.
    //
    // Stalest first on the broadcast pass. PostgREST promises no row order, so
    // before this the order was effectively arbitrary-but-stable — which, once the
    // pass stopped fitting inside its ceiling, meant the *same* two athletes were
    // truncated on every tick while the other fourteen were re-synced every five
    // minutes. Ordering by last success makes truncation rotate: whoever a tick
    // drops is at the front of the next one.
    const buildAthleteQuery = (cols: string, stalestFirst = true) => {
      const base = supabase.from('athletes').select(cols);
      // Nobody who left the club (people/delete soft, or deleted their own account —
      // api/account/delete) is pulled, credentials or not, on either path.
      const filtered = athleteId
        ? base.eq('id', athleteId).neq('status', 'removed')
        // R22 G1: a member whose row has no coach_id (auth/resolve-role writes one only when a
        // coaches row is found) was never in this pass, so their Garmin synced only when they
        // opened the app. Same OR as strava/sync-activities' broadcast.
        : base.or(`coach_id.eq.${COACH_ID},coach_id.is.null`).not('garmin_auth', 'is', null).neq('status', 'removed');
      const ordered =
        !athleteId && stalestFirst
          ? filtered.order('garmin_last_sync_at', { ascending: true, nullsFirst: true })
          : filtered;
      return ordered.returns<SyncAthleteRow[]>();
    };

    // gender/birth_date ride along so the profile auto-fill below can tell whether
    // this athlete still needs asking, without a second query per athlete.
    // garmin_auth_failed_at / garmin_last_sync_at feed the auth backoff (task 94); without them
    // (101 not applied) every athlete is simply attempted, as before — the shoe column stays.
    let { data: athletes, error: athError } = await buildAthleteQuery('id, name, garmin_auth, active_shoe_id, gender, birth_date, garmin_auth_failed_at, garmin_last_sync_at');
    if (athError?.code === '42703') {
      ({ data: athletes, error: athError } = await buildAthleteQuery('id, name, garmin_auth, active_shoe_id, gender, birth_date'));
    }
    if (athError?.code === '42703') {
      // active_shoe_id or garmin_last_sync_at not migrated yet — degrade to the
      // pre-shoes shape, unordered, rather than failing sync for every athlete
      // over one missing column.
      ({ data: athletes, error: athError } = await buildAthleteQuery('id, name, garmin_auth, gender, birth_date', false));
    }
    if (athError) throw athError;
    if (!athletes || athletes.length === 0) {
      return NextResponse.json({ synced: 0, message: 'No athletes with Garmin auth found' });
    }

    let totalSynced = 0;
    const results: Array<{ athleteId: string; name: string; synced: number; remaining?: number; notStored?: number; strength?: { inserted: number; upgraded: number; setsFetched: number }; upgradedFromStrava?: number; sameDeviceDupes?: number; profileFilled?: string[]; authFailed?: boolean; error?: string }> = [];
    const skipped: string[] = [];
    const backedOff: string[] = [];
    const rateBraked: string[] = [];
    const startedAt = Date.now();
    // Task 94: refuse-streak markers, so a repeat failure keeps the FIRST failure time.
    type AuthMarks = { id: string; garmin_auth_failed_at?: string | null; garmin_last_sync_at?: string | null };
    const failing = (a: AuthMarks) => isAuthFailing(a.garmin_auth_failed_at, a.garmin_last_sync_at);
    const markFailed = (a: AuthMarks) => (failing(a) ? Promise.resolve() : markProviderAuthFailed(supabase, a.id, 'garmin'));

    // Who failed lately without being refused goes last (lib/garmin/sync-hold). A member's own sync has no line.
    const holds = athleteId ? {} : await readSyncHolds(supabase, startedAt);
    const line = heldLast(athletes, holds, startedAt);
    let ownBrake = false; // this pass met the 429 itself
    let heldLimited = false; // a held account met it again: the other held ones wait for the next tick

    for (const athlete of line) {
      if (!athlete.garmin_auth) continue;
      const held = isHeld(holds, athlete.id, startedAt);

      // Out of budget: bow out instead of being killed mid-athlete. See
      // BROADCAST_BUDGET_MS — the point is that the caller gets a body saying
      // who was missed, and the passes queued behind this one still get to run.
      if (!athleteId && Date.now() - startedAt > budget) {
        skipped.push(athlete.name);
        continue;
      }
      // Task 94: a credential Garmin keeps refusing is retried on a backoff, not every tick.
      // A member's own sync (athleteId) always tries.
      if (!athleteId && !shouldAttemptGarmin(athlete, Date.now())) {
        backedOff.push(athlete.id);
        continue;
      }
      // Server-wide 429 brake (lib/garmin/auth-guard): Garmin limits this region's IP, and every
      // further call — including the OAuth2 refresh garmin-connect does inside getActivities —
      // extends the block. The broadcast pass holds; a member's own sync still tries.
      // 25.12: one account's 429 costs the others the brake's minute and not the whole tick: when this pass
      // met it, whoever has not failed waits it out, as long as the budget allows.
      const brake = athleteId ? 0 : garminBrakeRemaining();
      if ((held && heldLimited) || (brake > 0 && (held || !ownBrake || Date.now() - startedAt + brake > budget))) {
        rateBraked.push(athlete.id);
        continue;
      }
      if (brake > 0) await new Promise((r) => setTimeout(r, brake));

      // Q-188 PR 2: whatever this athlete's pass spent, a refreshed token is written back (finally).
      let usedClient: GarminClient | null = null;
      try {
        const client = new GarminClient(athlete.garmin_auth, athlete.id);
        let activities;
        usedClient = client;
        try {
          activities = await withTimeout(client.getActivities(0, 100), GARMIN_CALL_TIMEOUT_MS, 'Garmin activity list');
        } catch (fetchErr: any) {
          // A rejected credential is the one failure the athlete has to act on, and
          // until now it was indistinguishable from a Garmin blip: both landed in
          // `results` and the profile screen went on saying "Connected" either way.
          // `authFailed` is the field a member's own sync reads to say "reconnect" instead
          // of "up to date" — `error` is free text and also carries non-failures.
          // The library's own error has the status only in its text. An account that is held already, or one
          // member's own sync, does not trip the brake: neither may hold everybody, new logins included.
          const status = statusFromError(fetchErr);
          if (status === 429) {
            const trips = !athleteId && !held;
            reportGarminAuthFailure('sync_list', 429, 'activitylist', null, held, trips);
            if (trips) ownBrake = true;
            if (held) heldLimited = true;
          }
          const authFailed = looksLikeAuthFailure(fetchErr);
          if (authFailed) await markFailed(athlete);
          else if (!athleteId) await holdBack(supabase, holds, athlete.id, status, Date.now());
          results.push({ athleteId: athlete.id, name: athlete.name, synced: 0, ...(authFailed ? { authFailed: true } : {}), error: `Fetch failed: ${fetchErr.message}` });
          continue;
        }

        // Garmin answered, so the credential works — regardless of whether there
        // was anything new in the list. Stamped here rather than at the end of the
        // loop body because the three `continue`s below (no activities, no runs)
        // are successful syncs too, and a member who hasn't run this fortnight must
        // not be told their watch is disconnected.
        await markProviderSynced(supabase, athlete.id, 'garmin');
        await releaseHold(supabase, holds, athlete.id);

        // Gender and date of birth, from the watch account instead of from a form.
        // One extra Garmin request, and only while something is actually missing.
        const filledProfile = await fillMissingProfileFields(
          supabase,
          athlete.id,
          athlete as { gender?: string | null; birth_date?: string | null },
          () => garminProfileFields(client),
        );

        if (!activities || activities.length === 0) {
          results.push({ athleteId: athlete.id, name: athlete.name, synced: 0, error: 'No activities returned from Garmin' });
          continue;
        }

        // The rule every reader uses, so what is a run on the boards is stored too (virtual_run, ultra_run, obstacle_run).
        // The client writes 'unknown' for a missing type, so this never lets an untyped activity in.
        const runActivities = activities.filter(a => isRunType(a.activityType));

        // Strength (flag strength_training, per athlete; default off = no rows). Its own small path —
        // never the run pipeline below, which pushes, matches plans and fetches traces.
        let strength: Awaited<ReturnType<typeof syncGarminStrength>> | null = null;
        try {
          strength = await syncGarminStrength(supabase, athlete.id, activities.filter(a => isGarminStrength(a.activityType)),
            (id) => withTimeout(client.getExerciseSets(id), GARMIN_CALL_TIMEOUT_MS, 'Garmin exercise sets'),
            (id) => withTimeout(client.getActivityDetails(id, 1000), GARMIN_CALL_TIMEOUT_MS, 'Garmin strength HR'));
        } catch (e) {
          console.error('Garmin strength sync failed (runs continue):', errorCode(e));
        }

        if (runActivities.length === 0) {
          results.push({ athleteId: athlete.id, name: athlete.name, synced: 0, ...(strength?.inserted || strength?.upgraded ? { strength } : {}), error: `No runs. Types found: ${activities.slice(0, 5).map(a => a.activityType).join(', ')}` });
          continue;
        }

        // Only the ids in this list (≤100). Reading ALL of the athlete's rows hit
        // PostgREST's 1,000-row cap for long-time members: their newest runs fell off
        // the answer, looked new on every sync, and the #136 backfill below never saw them.
        const { data: existing, error: existingError } = await supabase
          .from('athlete_activities')
          .select('garmin_activity_id')
          .eq('athlete_id', athlete.id)
          .in('garmin_activity_id', runActivities.map(a => a.activityId));
        // Not read is not "all new": every run would cost its Garmin calls again. The next sync brings what is new.
        if (existingError) {
          console.error('Garmin sync: stored runs not read:', errorCode(existingError));
          results.push({ athleteId: athlete.id, name: athlete.name, synced: 0, ...(strength?.inserted || strength?.upgraded ? { strength } : {}), error: 'Internal error' });
          continue;
        }

        const existingIds = new Set((existing || []).map(e => e.garmin_activity_id));
        const freshActivities = runActivities.filter(a => !existingIds.has(a.activityId));

        // #136: runs already here from before migration 166 get their wall-clock time from
        // this same list — no extra Garmin call. A separate read, so a DB without the column
        // only skips this (the read above must never fail: it is what stops duplicates).
        const known = runActivities.filter(a => existingIds.has(a.activityId) && a.elapsedDuration && a.elapsedDuration >= a.duration);
        if (known.length) {
          const { data: noClock, error: clockErr } = await supabase.from('athlete_activities')
            .select('id, garmin_activity_id').eq('athlete_id', athlete.id).is('elapsed_duration', null)
            .in('garmin_activity_id', known.map(a => a.activityId));
          if (!clockErr) {
            for (const row of (noClock || []) as Array<{ id: string; garmin_activity_id: number }>) {
              const a = known.find(k => k.activityId === row.garmin_activity_id);
              if (a) await supabase.from('athlete_activities').update({ elapsed_duration: Math.round(a.elapsedDuration!) }).eq('id', row.id);
            }
          }
        }

        // Two Garmin devices, one run. An athlete wearing a watch AND a band
        // uploads the session twice under two different activity ids, so
        // `existingIds` can't see it and the cross-source check below won't
        // either — both rows are Garmin's. Measured 2026-09-09: 16.1 km with a
        // route and 14.7 km without, 47 seconds apart, in this same batch, both
        // on the club feed and both in his weekly total.
        //
        // Collapsed BEFORE the per-candidate work below, so the loser never costs
        // its 2-4 Garmin detail requests either.
        const { keep: candidateActivities, dropped: sameDeviceDupes } =
          dedupeSameSourceBatch(freshActivities);

        // Strava can independently import this same run (Garmin auto-export) —
        // strava/sync-activities' own existingByStrava check can never catch that,
        // since it's keyed by strava_activity_id. Without this, every such run gets
        // counted twice (badges, challenges, shoe mileage, teammate pushes). See
        // hasCrossSourceDuplicate's own comment.
        //
        // A Strava twin is UPGRADED rather than skipped. Both rows describe the
        // same run, but the watch knows where each lap ended and Strava's export
        // of it does not — so whichever cron happened to run first decided
        // whether the athlete sees the intervals they ran or a row of even
        // kilometres. Reported 2026-09-08 by an athlete looking at exactly that.
        //
        // Upgraded in place, never delete-and-reinsert: the row id is what the
        // feed item, its kudos and its comments point at, and a fresh insert
        // would also announce the run to the club a second time.
        const allNew: typeof candidateActivities = [];
        const allUpgrades: Array<{ rowId: string; activity: (typeof candidateActivities)[number] }> = [];
        for (const a of candidateActivities) {
          const twin = await findCrossSourceDuplicate(supabase, athlete.id, a.startTimeLocal, a.distance, a.duration);
          const verdict = twinVerdict(twin);
          if (verdict === 'insert') allNew.push(a);
          else if (verdict === 'upgrade' && twin) allUpgrades.push({ rowId: twin.id, activity: a });
          // 'skip' is left alone — see twinVerdict.
        }
        const newestFirst = (a: { startTimeLocal: string }, b: { startTimeLocal: string }) => (a.startTimeLocal < b.startTimeLocal ? 1 : -1);
        const newActivities = allNew.slice().sort(newestFirst).slice(0, NEW_RUNS_PER_SYNC);
        // Capped, because the first sync after this shipped is the expensive one: a
        // dual-connected athlete whose whole history arrived through Strava has every
        // run in this 100-activity list window eligible at once, at 2-4 SERIAL Garmin
        // requests each against a 300 s function ceiling — and the build loop below
        // runs before any write, so blowing the ceiling would cost the batch its new
        // runs too. Each row is upgraded at most once, so the backlog drains over the
        // hourly crons; the cap only decides how fast.
        //
        // Sorted newest-first EXPLICITLY rather than leaning on the list order, so
        // today's session is the one repaired first: `getActivities` happens to return
        // newest first, but a cap that silently depends on a provider's ordering is a
        // cap that spends a day draining the oldest end of the backlog if that ever
        // changes — and the athlete asking why their splits are wrong is asking about
        // this morning.
        const upgrades = allUpgrades
          .slice()
          .sort((a, b) => newestFirst(a.activity, b.activity))
          .slice(0, UPGRADES_PER_SYNC);

        // Declared out here so the per-athlete result below can report it.
        let upgradedFromStrava = 0;
        // Rows this sync actually wrote: a run left out for a twin, or one an overlapping
        // sync wrote first (the upsert skips it), is not new.
        let insertedCount = 0;
        // New runs this pass did not get to: the next one does.
        let remaining = allNew.length;
        // New runs the database would not take. The next pass tries them again.
        let notStored = 0;

        if (newActivities.length + upgrades.length > 0) {
          const rows: ActivityInsertRow[] = [];
          // The upgrades' traces, written once their rows are: a new run's goes in with it.
          const traces: Array<{
            garminActivityId: number;
            stream: Awaited<ReturnType<typeof client.getActivityTrace>>['stream'];
            laps: unknown[] | null;
          }> = [];
          // upsert + ignoreDuplicates (not a plain insert) — two overlapping
          // syncs for the same athlete (e.g. two workout-watch cron
          // invocations, one running long enough to still be in this
          // per-activity Garmin API loop when the next fires) can both
          // compute the same "new" activity from their own existingIds
          // snapshot; a plain insert would throw a unique_violation on the
          // second one, unlike Strava's per-activity upsert, which already
          // guards exactly this race.
          const upsertActivities = (payload: Record<string, unknown>[]) =>
            supabase
              .from('athlete_activities')
              .upsert(payload, { onConflict: 'athlete_id,garmin_activity_id', ignoreDuplicates: true })
              .select('id, garmin_activity_id');
          const insertedRows: Array<{ id: string; garmin_activity_id: number }> = [];

          // Columns an unapplied migration can leave missing, newest first. Each
          // retry drops only the column the error actually NAMES, one at a time:
          // a database without garmin_workout_id (migration 092) must not also
          // lose shoe attribution, which is what stripping both at once costs.
          const optionalColumns = ['elapsed_duration', 'workout_title', 'training_effect', 'executed_workout', 'garmin_workout_id', 'laps', 'shoe_id'];
          const dropped: string[] = [];
          let otherFailures = 0;
          /** Stores one new run as soon as it is built. Its row id, or null when it is not new after all. */
          const storeNew = async (a: (typeof newActivities)[number], row: ActivityInsertRow): Promise<string | null> => {
            // Look again for a twin right before writing. The check above ran before the
            // build loop, which makes several Garmin calls per run, and a Strava sync for
            // this athlete (the app's sync button runs both at once; so does the webhook
            // during the cron) can store the same run in that gap. Its snapshot predates
            // this insert, so both copies landed and nothing ever merged them. A run that
            // has a twin now is left out; the next sync upgrades that twin as usual.
            if (await findCrossSourceDuplicate(supabase, athlete.id, a.startTimeLocal, a.distance, a.duration)) return null;
            let payload: Record<string, unknown>[] = withoutColumns([row], dropped);
            let { data, error: insertError } = await upsertActivities(payload);
            while (insertError && dropped.length < optionalColumns.length) {
              const failure = insertError;
              // 42703/PGRST204: that column isn't there yet. 23503: active_shoe_id
              // was read once at the top of this request and the athlete deleted
              // that shoe mid-sync (this loop makes sequential Garmin detail/GPS
              // calls per activity, so the window can be seconds long) — the stale
              // reference fails the FK constraint. Either way, retry without the
              // column rather than losing the run (badges/streaks/teammate
              // notify/feedback prompt all depend on the insert succeeding).
              const drop =
                optionalColumns.find(c => !dropped.includes(c) && isMissingColumn(failure, c)) ||
                (failure.code === '23503' && !dropped.includes('shoe_id') ? 'shoe_id' : null);
              if (!drop) break;
              dropped.push(drop);
              payload = withoutColumns(payload, [drop]);
              ({ data, error: insertError } = await upsertActivities(payload));
            }
            if (insertError) throw insertError;
            insertedRows.push(...(data || []));
            return data?.[0]?.id ?? null;
          };

          // New runs first, then the ones replacing a Strava row: the two halves
          // of `rows` are sliced apart again below, and the notify loop pairs
          // `rows[i]` with `newActivities[i]`.
          const toBuild = [...newActivities, ...upgrades.map(u => u.activity)];
          for (const a of toBuild) {
            // One run at least, then no new one once the pass's time is up: what is left waits for the next pass.
            if (rows.length && Date.now() - startedAt > budget) break;
            // Detail and GPS are fetched INDEPENDENTLY, and the polyline is
            // requested unconditionally. Both matter:
            //  - the old code only fetched GPS when `detail.hasPolyline` was
            //    true, but that field reads null on every real response (see
            //    lib/garmin/activity-detail.ts), so no run ever got a route —
            //    hence no map anywhere in the app.
            //  - the old code fetched both inside one try, so a detail failure
            //    also cost the polyline.
            // getActivityGpsPoints already returns [] for a genuinely GPS-less
            // activity (treadmill) or any error, so it's safe to always ask.
            let detail: Record<string, unknown> | null = null;
            try {
              detail = await client.getActivityFull(a.activityId);
            } catch { /* the list row + polyline still carry most of it */ }
            // One details call, both answers. This endpoint's response carries the
            // per-sample trace as well as the polyline, and until now the sync read
            // the polyline out of it and dropped the rest — the trace is what makes
            // "did they run the 20 km block at 4:25" answerable at all, since a
            // whole-run average includes the warm-up and the strides.
            const { gpsPoints, stream } = await client.getActivityTrace(a.activityId, a.distance);
            const enriched = mapActivityDetail(detail, a, gpsPoints);

            // Laps at SYNC time, not when a human happens to open the run. They were
            // on-demand only, so 49 of the last 659 runs had any — meaning no rep
            // verdict was computable for the rest, on the screen every athlete sees.
            // `lapCount` comes free on the list row: 1 lap is the run itself and
            // tells the engine nothing, so only ask Garmin when there are markers.
            let lapDTOs: unknown[] = [];
            if ((a.lapCount || 0) > 1) {
              lapDTOs = await client.getActivitySplits(a.activityId);
            }
            const trace = {
              garminActivityId: a.activityId,
              stream,
              laps: lapsWorthStoring(lapDTOs) ? lapDTOs : null,
            };
            const laps = lapsWorthStoring(lapDTOs) ? narrowLaps(lapDTOs) : [];

            // The workout the device ran, but only when a lap says it ran one. Every
            // stamped lap carries `wktStepIndex`, an index into a step list this row
            // does not have — and the number is worse than useless without it, since a
            // "3" read against our own parsed plan names a different step than the
            // watch meant (repeat markers occupy indices; athletes run workouts we
            // didn't write). Gating on the stamp rather than asking for every activity
            // keeps this at zero extra requests for the ~85% of runs that are plain,
            // and it's the exact condition under which the answer is usable:
            // `garmin_workout_id` comes off a list field that doesn't always populate.
            let executedWorkout = null;
            if (laps.some(l => l.wktStepIndex != null) || a.workoutId) {
              executedWorkout = narrowExecutedWorkout(await client.getActivityWorkout(a.activityId));
            }

            const workoutTitle = executedWorkout ? workoutTitleOf(laps as never, executedWorkout as never) : null;
            rows.push({
              athlete_id: athlete.id,
              garmin_activity_id: a.activityId,
              activity_name: a.activityName,
              activity_type: a.activityType,
              start_time: a.startTimeLocal,
              distance: Math.round(a.distance),
              duration: Math.round(a.duration),
              // The timer above stops on pause; this one doesn't (#136, migration 166).
              ...(a.elapsedDuration && a.elapsedDuration >= a.duration ? { elapsed_duration: Math.round(a.elapsedDuration) } : {}),
              average_pace: a.distance > 0 ? Math.round(a.duration / (a.distance / 1000)) : null,
              average_hr: a.averageHR,
              max_hr: a.maxHR,
              calories: a.calories || null,
              elevation_gain: a.elevationGain,
              // Not on a run of long ago: an old ultra that comes in now was not run in today's shoe.
              shoe_id: Date.now() - new Date(a.startTimeLocal).getTime() > SHOE_MS ? null : athlete.active_shoe_id || null,
              ...(laps.length ? { laps } : {}),
              ...(executedWorkout ? { executed_workout: executedWorkout } : {}),
              // What the run did, by Garmin's own reading (migration 160): shown on the run page's
              // plan against execution (components/activity/RunAnalysis).
              ...(trainingEffectOf(a) ? { training_effect: trainingEffectOf(a) } : {}),
              // "10 × 1600" — what search finds the run by (migration 165).
              ...(workoutTitle ? { workout_title: workoutTitle } : {}),
              ...enriched,
            });
            const at = rows.length - 1;
            if (noYouthGps(athlete.id)) rows[at] = omitStoredGps(rows[at]);
            if (at >= newActivities.length) {
              traces.push(trace);
              continue;
            }
            // One run that will not store must not cost the others theirs: what follows this loop (followers, the
            // question, plan matching, badges, records) goes by `insertedRows`, where a failed run never is.
            let activityId: string | null = null;
            try {
              activityId = await storeNew(a, rows[at]);
            } catch (e) {
              notStored++;
              const code = String((e as { code?: unknown } | null)?.code ?? '');
              // The code only: the database's own words can carry the row. `run` tells the same run failing again from another one.
              console.error('Garmin sync: run not stored', { athleteId: athlete.id, day: a.startTimeLocal?.slice(0, 10) || null, run: runMark(a.activityId), code: errorCode(e) });
              // 22 / 23 = the database refused this row; the next one may be fine. Anything else twice, with nothing
              // stored yet, is the database itself: stop spending Garmin calls, the next pass tries again.
              if (!/^2[23]/.test(code)) otherFailures++;
              if (otherFailures >= 2 && !insertedRows.length) break;
              continue;
            }
            // Best-effort, like the traces below: a trace that fails to save costs that run its rep verdict only.
            try {
              if (activityId) await saveActivityStream(supabase, { activityId, ...trace, source: 'garmin' });
            } catch (e) {
              console.warn('Garmin sync: trace not stored', { athleteId: athlete.id, error: (e as Error)?.name ?? null });
            }
          }

          const upgradeRows = rows.slice(newActivities.length);
          remaining = allNew.length - Math.min(rows.length, newActivities.length);
          insertedCount = insertedRows.length;
          totalSynced += insertedCount;
          if (remaining) console.log('[garmin-sync] older runs wait for the next pass', { athleteId: athlete.id, stored: insertedCount, remaining });

          // Write the watch's own record of the run onto each Strava twin. Same row,
          // same id, so the feed item and its kudos survive.
          //
          // ADD, don't replace: `upgradePatch` strips the fields where Garmin's
          // answer is worse than the one already on the row — a null Garmin doesn't
          // report, the athlete's own name, and today's shoe on a month-old run. An
          // upgrade that erases data isn't one.
          //
          // Best-effort per row, and deliberately after the insert: a database
          // missing one of the optional columns must not cost the batch its new
          // runs just because an upgrade couldn't be written.
          const upgradedIds: Array<{ garminActivityId: number; rowId: string }> = [];
          for (let i = 0; i < upgradeRows.length; i++) {
            const { rowId, activity } = upgrades[i];
            let update: Record<string, unknown> = upgradePatch(upgradeRows[i]);
            const droppedHere: string[] = [];
            let { error: upgradeError } = await supabase.from('athlete_activities').update(update).eq('id', rowId);
            while (upgradeError && droppedHere.length < optionalColumns.length) {
              const drop =
                optionalColumns.find(c => !droppedHere.includes(c) && isMissingColumn(upgradeError, c)) ||
                (upgradeError.code === '23503' && !droppedHere.includes('shoe_id') ? 'shoe_id' : null);
              if (!drop) break;
              droppedHere.push(drop);
              update = withoutColumns([update], [drop])[0];
              ({ error: upgradeError } = await supabase.from('athlete_activities').update(update).eq('id', rowId));
            }
            if (upgradeError) {
              console.warn(`Upgrading Strava row ${rowId} to its Garmin activity failed:`, errorCode(upgradeError));
              continue;
            }
            upgradedFromStrava++;
            upgradedIds.push({ garminActivityId: activity.activityId, rowId });
          }

          // Map back to the real row id per Garmin activity, so kudos (which
          // targets athlete_activities.id, not the legacy garmin_activity_id)
          // has something real to reference.
          const idByGarminActivityId = new Map<number, string>(
            insertedRows.map((r) => [r.garmin_activity_id, r.id]),
          );
          // The upgraded rows already had ids; the trace loop below needs them
          // too, since the stream is what makes the laps readable.
          for (const u of upgradedIds) idByGarminActivityId.set(u.garminActivityId, u.rowId);

          // The runs of the last day among the stored ones: the only ones anybody is told about.
          const recentNew = newActivities.filter(
            a => idByGarminActivityId.has(a.activityId) && Date.now() - new Date(a.startTimeLocal).getTime() < RECENT_MS,
          );

          // One check per batch (not per activity) — checkShoeAlert already
          // sums every activity on the shoe, so re-checking per-row here would
          // just re-derive the same total repeatedly.
          if (athlete.active_shoe_id && recentNew.length > 0) await checkShoeAlert(athlete.active_shoe_id);

          // Store the evidence for each upgraded run. Best-effort by design:
          // a trace that fails to save costs that run its rep verdict, and nothing
          // else — never the sync, the badges or the teammate pushes below.
          for (const trace of traces) {
            const activityId = idByGarminActivityId.get(trace.garminActivityId);
            if (!activityId) continue; // deduped by the upsert — already has its own row
            await saveActivityStream(supabase, {
              activityId,
              garminActivityId: trace.garminActivityId,
              source: 'garmin',
              stream: trace.stream,
              laps: trace.laps,
            });
          }

          // Notify group teammates for each genuinely new run just inserted
          // above (never for anything filtered out of `newActivities` via
          // `existingIds`, i.e. never on a re-sync of something already
          // known). `rows` was built 1:1 in the same order as `newActivities`.
          // Never let a push failure break the sync itself.
          try {
            await Promise.all(
              newActivities.map(async (a, i) => {
                const row = rows[i];
                const activityId = idByGarminActivityId.get(a.activityId);
                if (!activityId) return; // shouldn't happen, but never notify without a real target
                try {
                  await notifyTeammatesOfActivity({
                    athleteId: athlete.id,
                    activityKey: `${athlete.id}-${a.activityId}`,
                    activityId,
                    distanceMeters: row.distance,
                    // Not every new row deserves an announcement: a first-ever
                    // connection backfills months of history as "new" here.
                    // notifyTeammatesOfActivity drops anything that finished
                    // over a day ago — same rule as the nudge below.
                    startTime: row.start_time,
                    durationSeconds: row.duration,
                  });
                } catch (notifyErr) {
                  console.warn('Teammate notify for a Garmin activity failed:', errorCode(notifyErr));
                }
              }),
            );
          } catch { /* belt-and-suspenders: inner catch already handles per-activity failures */ }

          // Post-workout nudge (PRD §1): push the athlete to fill the feedback
          // questionnaire for the day's MAIN workout. Inline (not cron) so
          // it's timely; never let a push failure break the sync. Skipped
          // when suppressPush is set (the morning workout-watch cron sends
          // its own teaser instead).
          //
          // Ledgered per athlete+day (notifyMainWorkoutFeedback), not scoped
          // to just this call's newActivities — a quality day often syncs as
          // several separate Garmin activities (warmup, interval/tempo set,
          // cooldown), and syncing more than once in a day (mid-run, then
          // again after finishing) used to fire this prompt once per call,
          // each only considering that call's own batch.
          // `newActivities` can now be empty — a batch of nothing but upgrades of
          // runs the club has already been told about, which is not news and not
          // a reason to ask anyone how their session went.
          // Only runs this sync stored: one left out for a twin is the other sync's to announce. And only
          // of the last day: a pass that goes on with an old history would ask about a run of last month.
          // With `question_after_match` on, after the match below (lib/plans/match-then-ask).
          const plan = matchAndAsk(supabase, athlete.id);
          if (!suppressPush && recentNew.length > 0) {
            const newest = recentNew.reduce((a, b) => (new Date(a.startTimeLocal) > new Date(b.startTimeLocal) ? a : b));
            // Garmin's startTimeLocal is "2026-07-12 06:01:40" (a space, no T), so
            // split('T') returned the whole string and the prompt's day query never
            // matched: no Garmin member got "how was your workout?".
            await plan.ask(() => notifyMainWorkoutFeedback({ athleteId: athlete.id, dateStr: activityLocalDateStr(newest.startTimeLocal) }));
          }

          // "Customize your post" nudge — same sheet the Strava client-side
          // sync-diff opens in dashboard/page.tsx, but a Garmin sync runs on
          // a server schedule with no page open to diff against, so this
          // deep-links straight into that same sheet via ?editActivity=<id>
          // instead. 24h guard: a first-ever Garmin connection backfills
          // months of history as "new" here — skip anything older so that
          // backfill doesn't pop the sheet for a run from months ago.
          try {
            if (recentNew.length > 0) {
              const latest = recentNew.reduce((a, b) => (new Date(a.startTimeLocal) > new Date(b.startTimeLocal) ? a : b));
              const latestRowId = idByGarminActivityId.get(latest.activityId);
              if (latestRowId) {
                await notifyAthlete({
                  athleteId: athlete.id,
                  kind: 'activity_sync_editor',
                  copy: activitySyncedCopy,
                  url: `/dashboard?editActivity=${latestRowId}`,
                  tag: `activity-sync-editor-${latestRowId}`,
                  category: 'workouts',
                });
              }
            }
          } catch { /* push is best-effort */ }

          // Attribute the new runs to the workouts they were run for. Only the
          // Strava sync used to do this, and the club is overwhelmingly Garmin —
          // so for most athletes nothing was ever matched to a plan unless a
          // coach opened the match-review panel by hand.
          await plan.match();

          // Not while older runs are still on their way: against half a history an ordinary run is a record.
          if (!remaining) {
            // New activities can move a PR bucket, the cumulative-distance total,
            // or the run streak — all evaluated in TypeScript (not SQL), so this
            // is "instant enough" right after sync instead of a DB trigger. Never
            // let a badge-check failure break the sync itself.
            try {
              await checkAndAwardBadges(athlete.id);
            } catch { /* badge check is best-effort */ }
            // A record this sync just broke: push + the in-app sheet (lib/prs/new-record-alert.ts).
            try {
              await notifyNewRecords(athlete.id);
            } catch { /* best-effort, like the badges */ }
            try {
              await checkAndAwardChallenges(athlete.id);
            } catch { /* challenge check is best-effort */ }
          }
        }

        results.push({
          athleteId: athlete.id,
          name: athlete.name,
          synced: insertedCount,
          // The stamp above says that Garmin answered, not that everything is in: this does.
          ...(remaining ? { remaining } : {}),
          ...(notStored ? { notStored } : {}),
          // Nothing got in: "no new runs" would be wrong, so the member's own sync hears of a failure, as before.
          ...(notStored && !insertedCount ? { error: 'Internal error' } : {}),
          ...(upgradedFromStrava ? { upgradedFromStrava } : {}),
          ...(strength?.inserted || strength?.upgraded ? { strength } : {}),
          // Reported, not silent: a run dropped here is a row the athlete would
          // otherwise have seen, and "which of my devices won" is the first
          // question anybody asks about it.
          ...(sameDeviceDupes.length ? { sameDeviceDupes: sameDeviceDupes.length } : {}),
          // Reported so a one-off "did the auto-fill actually work" question has an
          // answer without querying the table.
          ...(filledProfile.length ? { profileFilled: filledProfile } : {}),
        });
      } catch (e: any) {
        const authFailed = looksLikeAuthFailure(e);
        if (authFailed) await markFailed(athlete);
        // R12: the body says only 'Internal error' (no internals to the client), so this line is
        // the one record of what broke — it used to be none, and the athlete's runs just stopped.
        // Name or code, and the status, only: a garmin-connect (axios) error carries the request config, headers and all.
        console.error('Garmin sync failed for athlete', athlete.id, { status: errorStatus(e) ?? null, authFailed, error: errorCode(e) });
        results.push({ athleteId: athlete.id, name: athlete.name, synced: 0, ...(authFailed ? { authFailed: true } : {}), error: 'Internal error' });
      } finally {
        if (usedClient) await persistRefreshedGarminTokens(supabase, athlete.id, usedClient);
      }
    }

    // `skipped` only ever appears when the budget bit, so a non-empty value in the
    // cron log is the signal that the club has outgrown one tick.
    return NextResponse.json({ synced: totalSynced, results, ...(skipped.length ? { skipped } : {}), ...(backedOff.length ? { backedOff: backedOff.length } : {}), ...(rateBraked.length ? { rateBraked: rateBraked.length } : {}) });
  } catch (error: any) {
    console.error('Activity sync error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Sync failed'), { status: 500 });
  }
}

/**
 * Re-runnable enrichment backfill for rows the POST path stored with missing
 * columns — chiefly the whole pre-fix history, whose `has_polyline: false`
 * meant no GPS was ever fetched and so no `route_preview` was ever built.
 *
 *   ?mode=route    (default) rows with no stored GPS — the map repair
 *   ?mode=missing  rows with no avg_cadence — the original behaviour
 *   ?mode=workout  rows with no garmin_workout_id — plan attribution for history
 *                  (lib/garmin/workout-id-backfill.ts; one Garmin request per
 *                  athlete rather than two per row, so `limit` goes to 1000)
 *   ?mode=stream   rows with no activity_streams row — the per-sample trace, the
 *                  laps, and (for a run whose laps are stamped) the step list those
 *                  stamps index into: the evidence for "did they run the session"
 *                  (lib/garmin/stream-backfill.ts; 1-3 Garmin requests per row,
 *                  `limit` capped at 60, `?refetch=1` to re-fetch existing rows)
 *   ?mode=history  activities from BEFORE the athlete connected, which the POST
 *                  path's single `getActivities(0, 100)` never asked for and
 *                  never will (lib/garmin/history-backfill.ts). The only mode
 *                  here that ADDS rows rather than filling columns on existing
 *                  ones, and the only one whose cursor is a page rather than a
 *                  `before` timestamp — it walks Garmin's list backwards, so
 *                  there is no row in the table yet to take a cursor from.
 *                  ?pages=N per athlete (default 3), ?fromPage=N to resume from
 *                  a previous response's `nextPage`, ?athleteId=… for one
 *                  athlete, ?rematch=1 to re-run plan matching after.
 *   ?limit=N       rows per call, 1-100 (default 25; Garmin calls are serial,
 *                  ~2 requests per row, so keep it inside maxDuration)
 *   ?before=<ISO>  only rows older than this start_time — the batch cursor
 *   ?since=<ISO>   mode=workout only: floor on start_time, to scope a one-off
 *                  run to a single day instead of the whole history
 *   ?athleteId=…   mode=workout only: one athlete instead of the club
 *
 * `mode=route` selects on `gps_points IS NULL` — migration 018's own definition
 * of "not yet fetched" — and deliberately NOT on `has_polyline`. That flag is
 * unreliable in exactly the rows this backfill exists to repair: the pre-fix
 * sync read `hasPolyline` from the activity-LIST row (which populates) while
 * gating the GPS fetch on the detail root (which is null in production), so it
 * stored has_polyline=true with no route behind it. Measured live: 316 rows
 * flagged true, gps_points NULL — invisible to a has_polyline filter, and all
 * of them recent, which is precisely the stretch of feed anyone actually looks
 * at. Cross-checked at the same time: 0 rows have gps_points without a
 * route_preview, so migration 047's trigger fires correctly on UPDATE and the
 * only thing ever missing is the GPS itself.
 *
 * Reachable set, measured: 1064 rows. The other 230 route-less rows are
 * Strava-sourced and are skipped by the id filter below — Garmin cannot supply
 * their routes at any price.
 *
 * `before` is what makes a full-history sweep terminate. Without it the filter
 * alone can't distinguish "GPS not fetched yet" from "this run genuinely has no
 * GPS" (a treadmill session keeps a NULL gps_points forever), so those rows
 * sit at the top of every ascending-recency batch and the caller re-processes
 * the same 20 rows for eternity — observed live: routesAdded decayed 19 → 8 as
 * the clog grew. The response returns `nextBefore`, the oldest start_time this
 * call touched, for the caller to pass back on the next one.
 *
 * Idempotent and non-destructive: nulls are never written over existing
 * values, and gps_points/has_polyline are only touched when a real route came
 * back — a transient Garmin failure must not wipe a route it already has.
 */
export async function PATCH(request: Request) {
  try {
    // Staff-only: this walks the activity table making two Garmin requests per
    // row, so an open handler was a way to burn the club's Garmin quota.
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    const supabase = createServerClient();
    const noYouthGps = await youthGpsStoreGuard(supabase);
    const { searchParams } = new URL(request.url);
    const requestedMode = searchParams.get('mode');
    const mode = requestedMode === 'missing' || requestedMode === 'workout'
      || requestedMode === 'stream' || requestedMode === 'history'
      ? requestedMode
      : 'route';
    const limit = Math.min(Math.max(Number(searchParams.get('limit')) || 25, 1), 100);
    const before = searchParams.get('before');

    // Also its own pass, and for a stronger reason than the others: the loop
    // below enriches rows that EXIST, and the whole point here is that the rows
    // do not — so there is nothing for a row-shaped select to return. Reads
    // Garmin's list, not the table.
    if (mode === 'history') {
      const result = await backfillGarminHistory(supabase, {
        athleteId: searchParams.get('athleteId'),
        maxPages: Number(searchParams.get('pages')) || undefined,
        fromPage: Number(searchParams.get('fromPage')) || undefined,
        rematch: searchParams.get('rematch') === '1',
      });
      return NextResponse.json({ mode, ...result });
    }

    // Its own pass: this one is keyed on garmin_workout_id itself (the filters
    // below can't reach an already-enriched row) and needs no per-row Garmin
    // call, so it doesn't belong in the loop underneath.
    if (mode === 'workout') {
      const result = await backfillGarminWorkoutIds(supabase, {
        limit: Number(searchParams.get('limit')) || undefined,
        before,
        since: searchParams.get('since'),
        athleteId: searchParams.get('athleteId'),
      });
      if (result.unmigrated) {
        return NextResponse.json(
          { error: 'athlete_activities.garmin_workout_id is missing — apply migration 092 first', mode },
          { status: 409 },
        );
      }
      return NextResponse.json({ mode, ...result });
    }

    // Also its own pass: keyed on "has no row in activity_streams", which the
    // athlete_activities filters below cannot express, and it writes to a different
    // table.
    if (mode === 'stream') {
      const result = await backfillActivityStreams(supabase, {
        limit: Number(searchParams.get('limit')) || undefined,
        before,
        since: searchParams.get('since'),
        athleteId: searchParams.get('athleteId'),
        refetch: searchParams.get('refetch') === '1',
      });
      if (result.unmigrated) {
        return NextResponse.json(
          { error: 'activity_streams is missing — apply migration 094 first', mode },
          { status: 409 },
        );
      }
      return NextResponse.json({ mode, ...result });
    }

    let query = supabase
      .from('athlete_activities')
      .select('id, garmin_activity_id, athlete_id, start_time, has_polyline')
      // `> 0`, not merely NOT NULL: a Strava-sourced row stores the NEGATED
      // Strava id in this column (source='strava', garmin_activity_id =
      // -strava_activity_id), so a null check lets 230 rows through that Garmin
      // has never heard of. Every one of them costs two doomed Garmin requests
      // and comes back all-null, which then looks exactly like "this run has no
      // GPS". Those rows need Strava's own polyline, not this endpoint.
      .gt('garmin_activity_id', 0)
      .order('start_time', { ascending: false })
      .limit(limit);
    query = mode === 'missing' ? query.is('avg_cadence', null) : query.is('gps_points', null);
    if (before) query = query.lt('start_time', before);

    const { data: activities, error: selectError } = await query;
    if (selectError) throw selectError;

    if (!activities || activities.length === 0) {
      return NextResponse.json({ enriched: 0, mode, nextBefore: null, message: 'Nothing left to enrich' });
    }

    // Rows come back newest-first, so the last one is the oldest this call saw.
    const nextBefore = (activities[activities.length - 1] as { start_time: string }).start_time;

    const athleteIds = [...new Set(activities.map(a => a.athlete_id))];
    const { data: athletes, error: athletesError } = await supabase
      .from('athletes')
      .select('id, garmin_auth')
      .in('id', athleteIds)
      .not('garmin_auth', 'is', null);
    if (athletesError) throw athletesError;

    if (!athletes || athletes.length === 0) {
      return NextResponse.json({ error: 'No athletes with Garmin auth' }, { status: 404 });
    }

    const clientMap = new Map<string, GarminClient>();
    for (const ath of athletes) {
      clientMap.set(ath.id, new GarminClient(ath.garmin_auth as GarminAuth | string, ath.id));
    }

    // One activity-LIST fetch per athlete, indexed by activityId: the list row
    // is the fallback source mapActivityDetail needs when the detail response
    // comes back all-null, and it's a single request for up to 100 rows.
    const listCache = new Map<string, Map<number, ActivityListFallback>>();
    const listFor = async (athleteId: string, client: GarminClient) => {
      const cached = listCache.get(athleteId);
      if (cached) return cached;
      let index = new Map<number, ActivityListFallback>();
      try {
        const list = await client.getActivities(0, 100);
        index = new Map(list.map(a => [a.activityId, a]));
      } catch { /* fallback source is optional */ }
      listCache.set(athleteId, index);
      return index;
    };

    let enriched = 0;
    let routesAdded = 0;
    const errors: string[] = [];

    for (const act of activities) {
      const client = clientMap.get(act.athlete_id);
      if (!client) continue;

      try {
        let detail: Record<string, unknown> | null = null;
        try {
          detail = await client.getActivityFull(act.garmin_activity_id);
        } catch { /* the list row + polyline still carry most of it */ }
        const gpsPoints = await client.getActivityGpsPoints(act.garmin_activity_id);
        const list = (await listFor(act.athlete_id, client)).get(act.garmin_activity_id) || {};
        const mapped = mapActivityDetail(detail, list, gpsPoints);

        // Drop nulls: an absent value here means "Garmin didn't tell us", not
        // "clear the column". Ditto gps_points/has_polyline unless a real
        // route came back — writing [] would clobber an existing polyline and
        // re-fire migration 047's trigger to null out route_preview.
        const { gps_points, has_polyline, ...scalars } = mapped;
        // S5 (flag `youth_no_gps_store`, off): a U21 youth's run gets no place, point or trace here.
        const noGpsHere = noYouthGps(act.athlete_id);
        const update: Record<string, unknown> = Object.fromEntries(
          Object.entries(noGpsHere ? omitStoredGps(scalars as Record<string, unknown>) : scalars).filter(([, v]) => v != null),
        );
        if (!noGpsHere && has_polyline) {
          update.gps_points = gps_points;
          update.has_polyline = true;
          routesAdded++;
        } else if (!noGpsHere && act.has_polyline) {
          // Garmin has no polyline for this run, yet the flag claims one. Clear
          // it so `hasRoute` in lib/feed/project.ts stops promising a map that
          // can never be drawn. gps_points stays NULL rather than [] — "not
          // fetched" is the honest state, and writing [] would make the row
          // indistinguishable from a real empty route.
          update.has_polyline = false;
        }

        if (Object.keys(update).length > 0) {
          let { error: updateError } = await supabase.from('athlete_activities').update(update).eq('id', act.id);
          // Historical rows pick up their Garmin workout id here — but only the
          // ones this endpoint's own filters select (mode=route: no gps_points,
          // mode=missing: no avg_cadence). A row that is already fully enriched
          // is never revisited, so its workout id stays NULL; `mode=workout`
          // above is the pass keyed on the column itself, and it's the one to
          // use for history. Retry without it rather than reporting every row as
          // an error and repairing no routes.
          if (isMissingColumn(updateError, 'garmin_workout_id')) {
            const { garmin_workout_id: _unmigrated, ...rest } = update;
            ({ error: updateError } = await supabase.from('athlete_activities').update(rest).eq('id', act.id));
          }
          if (updateError) throw updateError;
          enriched++;
        }
      } catch (e: any) {
        errors.push(`${act.garmin_activity_id}: ${e.message}`);
      }
    }
    await persistRefreshedGarminTokensForAll(supabase, clientMap);

    return NextResponse.json({
      enriched,
      routesAdded,
      total: activities.length,
      mode,
      nextBefore,
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (error: any) {
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    // Staff-only: this is the raw-Garmin-field dump used for debugging, and it
    // returns a real athlete's activity payload verbatim.
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !caller.isStaff) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    const supabase = createServerClient();
    const { data: athletes, error: athletesError } = await supabase
      .from('athletes')
      .select('id, name, garmin_auth')
      .eq('coach_id', COACH_ID)
      .not('garmin_auth', 'is', null)
      .limit(1);
    if (athletesError) throw athletesError;

    if (!athletes || athletes.length === 0) {
      return NextResponse.json({ error: 'No athletes' }, { status: 404 });
    }

    const client = new GarminClient(athletes[0].garmin_auth as GarminAuth | string);
    // The raw library call, on purpose: this probe exists to show every key Garmin sends.
    const raw = await client.rawActivitiesProbe(0, 2) as Array<Record<string, unknown>>;
    const sample = raw[0];
    const keys = Object.keys(sample || {});
    const relevant = {
      startLatitude: sample?.startLatitude,
      startLongitude: sample?.startLongitude,
      endLatitude: sample?.endLatitude,
      endLongitude: sample?.endLongitude,
      hasPolyline: sample?.hasPolyline,
      lapCount: sample?.lapCount,
      locationName: sample?.locationName,
      vO2MaxValue: sample?.vO2MaxValue,
      avgStrideLength: sample?.avgStrideLength,
      averageRunningCadenceInStepsPerMinute: sample?.averageRunningCadenceInStepsPerMinute,
      movingDuration: sample?.movingDuration,
      steps: sample?.steps,
    };
    return NextResponse.json({ keys, relevant, raw: sample });
  } catch (error: any) {
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const athleteId = searchParams.get('athleteId');

    // Coaches/admins may request the whole club (roster feed); everyone else is
    // scoped to their own activities.
    //
    // The previous version resolved staff status from `x-user-email`, and — worse
    // — never checked that a non-staff caller's `athleteId` was their OWN. So an
    // unauthenticated GET naming any athlete returned that athlete's entire
    // history: verified live against production, 147 activities / 5.9MB with
    // name, HR, pace and GPS start/end coordinates. No client in the app calls
    // this GET at all.
    const { denied, caller } = await requireCallerForAthlete(request, athleteId);
    if (denied) return denied;
    const isStaff = caller.isSuperUser || caller.isStaff;

    const supabase = createServerClient();

    const baseCols = `
        id, athlete_id, garmin_activity_id, activity_name, activity_type,
        start_time, distance, duration, moving_duration, average_pace, average_hr, max_hr,
        calories, elevation_gain, start_lat, start_lng, end_lat, end_lng,
        avg_cadence, avg_stride_length, vo2max, lap_count, location_name,
        has_polyline, splits, created_at,
        athletes (name, approved)`;

    const runQuery = (cols: string) => {
      let q = supabase
        .from('athlete_activities')
        .select(cols)
        .order('start_time', { ascending: false })
        .limit(200);
      // Scope to the caller unless they're verified staff.
      if (!isStaff && athleteId) q = q.eq('athlete_id', athleteId);
      return q;
    };

    // Prefer selecting gps_points; fall back gracefully if the column hasn't
    // been added yet (migration 018 not yet run) so the feed never 500s.
    let activities: ActivityFeedRow[] | null = null;
    let error: { message: string } | null = null;
    ({ data: activities, error } = (await runQuery(`${baseCols}, gps_points`)) as unknown as FeedRead);

    if (error) {
      ({ data: activities, error } = (await runQuery(baseCols)) as unknown as FeedRead);
    }

    if (error) throw error;

    // A run of somebody not let in yet: whose it is, by the caller.
    const view = (activities || []).some((a) => a.athletes?.approved === false) ? await waitingView(supabase, caller) : OPEN;
    const enriched = (activities || []).filter((a) => view(String(a.athlete_id)) !== 'gone').map((a) => ({
      ...a,
      athlete_name: view(String(a.athlete_id)) === 'dash' ? HIDDEN_NAME : a.athletes?.name || 'Unknown',
      athletes: undefined,
    }));

    return NextResponse.json({ activities: enriched });
  } catch (error: any) {
    console.error('Fetch activities error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to fetch'), { status: 500 });
  }
}
