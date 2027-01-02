import type { createServerClient } from '@/lib/supabase/server';
import { persistRefreshedGarminTokens } from '@/lib/garmin/persist-tokens';
import { GarminClient } from '@/lib/garmin/client';
import { onThisAccount } from '@/lib/garmin/account-change';
import { COACH_ID } from '@/lib/constants';
import { israelToday, planWeekStartOf } from '@/lib/utils';
import { PACE_GROUPS_UNCLEAR, clubPaceGroupOf, clubPaceGroupsClear, type PaceGroupSource } from '@/lib/plans/pace-group';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import { readSetting, writeSetting } from '@/lib/week-setup/server';
import { errorCode } from '@/lib/errors/swallowed';

/**
 * Taking the club week back off the watches of runners who should never have had it.
 *
 * The owner's rule (Ofer, 2026-12-01): ONLY runners in pace group 1, 2 or 3 receive the
 * club week (lib/plans/pace-group `clubPaceGroupOf`). Before it, the planner and the send
 * route defaulted anyone without a pace group to `group2`, so academy-only trainees and
 * unplaced members got the whole club week on their Garmin. The send no longer does that;
 * this removes what it already put there.
 *
 * What counts: a `workout_deliveries` row of a CLUB plan (`weekly_plans.athlete_id IS NULL`)
 * that has a Garmin workout id, dated STRICTLY after today (Israel date — today's session
 * may be on the wrist right now; a past day's row is what plan matching reads), that was
 * NOT already matched to a run (`device_confirmed_at`, an `activity_plan_matches` row for
 * its plan + workout key, or an `athlete_activities` row carrying its Garmin workout id),
 * whose athlete is not in pace group 1–3 right now.
 *
 * - **Refuses when the groups are unclear.** Not three groups (or those and the fourth pack), or a goal that
 *   doesn't read as a time (`clubPaceGroupsClear`): the fastest-first order is a guess,
 *   so nothing is listed or deleted — `status: 'not-applied'`, `reason: 'pace groups unclear'`.
 * - **Only the admin route deletes.** `source: 'push'` is dry-run only (enforced here):
 *   a club send lists what it would clean for the athletes it left out, nothing more.
 *
 * - **Idempotent.** A row is deleted only after Garmin confirmed the delete, or answered
 *   that the workout is already gone (404) — so a second run finds nothing left to do,
 *   and a failed delete leaves the row to be retried next time.
 * - **Rate-limited.** One Garmin call at a time, `gapMs` apart, at most `maxDeletes` per
 *   run; the rest is reported as `deferred` and picked up by the next run.
 * - **Dry run writes nothing** — no Garmin call, no row change, no audit entry. It returns
 *   the same list a real run would act on.
 * - **Logged.** Every real run that removed or failed anything appends an audit entry
 *   (`app_settings` key `club_week_cleanup_audit`, newest 100) and a console line.
 *   Admin-route runs (`source: 'admin'`) are always audited, even when nothing was found.
 *
 * Cron-safe: no request, no session, no UI — a caller with a service-role client can run
 * it on a schedule. It performs NO authorization of its own: the admin route gates it.
 */

type Db = ReturnType<typeof createServerClient>;

export const CLEANUP_AUDIT_KEY = 'club_week_cleanup_audit';
const AUDIT_KEEP = 100;

export interface StrayWorkout { deliveryId: string; planId: string; weekStart: string; date: string; workoutKey: string | null; garminWorkoutId: string }
export interface StrayAthlete { athleteId: string; name: string; reason: 'no-group' | 'not-in-pace-group'; workouts: StrayWorkout[] }

export interface CleanupOutcome {
  /** `not-applied`: refused (see `reason`) — nothing listed, nothing deleted. */
  status: 'applied' | 'not-applied';
  reason?: typeof PACE_GROUPS_UNCLEAR;
  dryRun: boolean;
  /** Week starts looked at (Sunday, `weekly_plans.week_start_date`). */
  weeks: string[];
  athletes: StrayAthlete[];
  /** Real runs only. */
  removed: number;
  failed: Array<{ athleteId: string; deliveryId: string; error: string }>;
  /** Left for the next run by the per-run cap. */
  deferred: number;
}

export interface CleanupAuditEntry {
  at: string;
  by: { athleteId: string | null; name: string } | null;
  source: 'admin' | 'push' | 'cron';
  weeks: string[];
  athletes: number;
  removed: number;
  failed: number;
  deferred: number;
}

/**
 * The strays, without touching anything. `week` = one week start; omitted = this week and later.
 * `athleteIds`: only these athletes — an EMPTY list means nobody (never "everyone").
 */
export async function findClubWeekStrays(supabase: Db, opts: { week?: string | null; athleteIds?: string[] | null } = {}): Promise<{
  status: CleanupOutcome['status']; reason?: CleanupOutcome['reason']; weeks: string[]; athletes: StrayAthlete[];
}> {
  const today = israelToday();
  // The groups first: without a clear fastest-first order nothing is judged at all.
  const { data: groups, error: gErr } = await supabase.from('groups').select('id, pace_profile, created_at').eq('coach_id', COACH_ID);
  // Fail closed: without the groups every athlete would read as "not in a pace group".
  if (gErr || !groups) throw new Error(`groups: ${gErr?.message ?? 'no data'}`);
  const testOnly = await testOnlyGroupIds(supabase, { orThrow: true });
  // created_at order = /api/groups' order, the tie-break for groups with no readable goal.
  const sources: PaceGroupSource[] = (groups as Array<{ id: string; pace_profile: { marathonGoal?: string | number | null } | null; created_at?: string | null }>)
    .slice().sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')))
    .map((g) => ({ id: g.id, marathonGoal: g.pace_profile?.marathonGoal ?? null, testOnly: testOnly.has(g.id) }));
  if (!clubPaceGroupsClear(sources)) return { status: 'not-applied', reason: PACE_GROUPS_UNCLEAR, weeks: [], athletes: [] };

  let planQuery = supabase.from('weekly_plans').select('id, week_start_date').eq('coach_id', COACH_ID).is('athlete_id', null);
  planQuery = opts.week ? planQuery.eq('week_start_date', opts.week) : planQuery.gte('week_start_date', planWeekStartOf(today));
  const { data: plans, error: planErr } = await planQuery;
  if (planErr) throw new Error(`club plans: ${planErr.message}`);
  const planWeek = new Map(((plans ?? []) as Array<{ id: string; week_start_date: string }>).map((p) => [p.id, String(p.week_start_date).slice(0, 10)]));
  const weeks = [...new Set(planWeek.values())].sort();
  if (!planWeek.size || (opts.athleteIds && !opts.athleteIds.length)) return { status: 'applied', weeks, athletes: [] };

  let delQuery = supabase.from('workout_deliveries')
    .select('id, plan_id, athlete_id, workout_date, workout_key, garmin_workout_id, device_confirmed_at, status, error_message')
    .in('plan_id', [...planWeek.keys()])
    .gt('workout_date', today)
    .not('garmin_workout_id', 'is', null);
  if (opts.athleteIds) delQuery = delQuery.in('athlete_id', opts.athleteIds);
  const { data: rows, error: delErr } = await delQuery;
  if (delErr) throw new Error(`deliveries: ${delErr.message}`);
  type Row = { id: string; plan_id: string; athlete_id: string; workout_date: string; workout_key: string | null; garmin_workout_id: string | null; device_confirmed_at?: string | null; status?: string | null; error_message?: string | null };
  // A copy on a Garmin account they left can't be deleted from this one, and its row is the record of it.
  const future = (await onThisAccount(supabase, (rows ?? []) as Row[]))
    .filter((r) => !!r.garmin_workout_id && String(r.workout_date).slice(0, 10) > today && !r.device_confirmed_at);
  if (!future.length) return { status: 'applied', weeks, athletes: [] };

  const ids = [...new Set(future.map((r) => r.athlete_id))];
  const gids = [...new Set(future.map((r) => String(r.garmin_workout_id)))];
  const [{ data: people, error: aErr }, { data: matches, error: mErr }, { data: runs, error: rErr }] = await Promise.all([
    supabase.from('athletes').select('id, name, group_id').in('id', ids),
    supabase.from('activity_plan_matches').select('athlete_id, weekly_plan_id, workout_key').in('weekly_plan_id', [...new Set(future.map((r) => r.plan_id))]).in('athlete_id', ids),
    supabase.from('athlete_activities').select('garmin_workout_id').in('garmin_workout_id', gids),
  ]);
  if (aErr) throw new Error(`athletes: ${aErr.message}`);
  // Fail closed: if we can't tell whether a delivery was run, we don't touch it.
  if (mErr) throw new Error(`plan matches: ${mErr.message}`);
  if (rErr) throw new Error(`activities: ${rErr.message}`);
  const matchedKey = new Set(((matches ?? []) as Array<{ athlete_id: string; weekly_plan_id: string; workout_key: string }>)
    .map((m) => `${m.athlete_id}|${m.weekly_plan_id}|${m.workout_key}`));
  const runGids = new Set(((runs ?? []) as Array<{ garmin_workout_id: string | null }>).map((r) => String(r.garmin_workout_id)));
  const deliveries = future.filter((r) =>
    !runGids.has(String(r.garmin_workout_id))
    && !(r.workout_key && matchedKey.has(`${r.athlete_id}|${r.plan_id}|${r.workout_key}`)));

  const byId = new Map(((people ?? []) as Array<{ id: string; name: string | null; group_id: string | null }>).map((a) => [a.id, a]));
  const out: StrayAthlete[] = [];
  for (const id of ids) {
    const a = byId.get(id);
    const mine = deliveries.filter((r) => r.athlete_id === id);
    // A row whose athlete is gone isn't ours to judge here.
    if (!a || !mine.length || clubPaceGroupOf(sources, a.group_id)) continue;
    out.push({
      athleteId: id,
      name: a.name || '',
      reason: a.group_id ? 'not-in-pace-group' : 'no-group',
      workouts: mine
        .sort((x, y) => String(x.workout_date).localeCompare(String(y.workout_date)))
        .map((r) => ({
          deliveryId: r.id, planId: r.plan_id, weekStart: planWeek.get(r.plan_id) || '',
          date: String(r.workout_date).slice(0, 10), workoutKey: r.workout_key ?? null, garminWorkoutId: String(r.garmin_workout_id),
        })),
    });
  }
  return { status: 'applied', weeks, athletes: out };
}

const isGone = (e: unknown): boolean => {
  const err = e as { status?: number; response?: { status?: number }; message?: string } | null;
  return err?.status === 404 || err?.response?.status === 404 || /\b404\b|not found/i.test(err?.message || '');
};

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function cleanClubWeekStrays(supabase: Db, opts: {
  dryRun: boolean;
  week?: string | null;
  /** Only these athletes (the push flow passes the ones it just left out). */
  athleteIds?: string[] | null;
  source?: CleanupAuditEntry['source'];
  actor?: CleanupAuditEntry['by'];
  maxDeletes?: number;
  gapMs?: number;
  /** For tests. */
  clientFor?: (garminAuth: unknown) => { deleteWorkout: (id: string) => Promise<void> };
}): Promise<CleanupOutcome> {
  // Only the admin route deletes. A club send may ask what it WOULD clean, never more.
  if (opts.source === 'push' && !opts.dryRun) throw new Error('club-week cleanup: a push may only dry-run');
  const found = await findClubWeekStrays(supabase, { week: opts.week, athleteIds: opts.athleteIds });
  if (found.status === 'not-applied') {
    console.warn('[club-week-cleanup] not-applied:', found.reason);
    return { status: 'not-applied', reason: found.reason, dryRun: opts.dryRun, weeks: [], athletes: [], removed: 0, failed: [], deferred: 0 };
  }
  const { weeks, athletes } = found;
  const total = athletes.reduce((n, a) => n + a.workouts.length, 0);
  if (opts.dryRun) return { status: 'applied', dryRun: true, weeks, athletes, removed: 0, failed: [], deferred: 0 };

  const maxDeletes = opts.maxDeletes ?? 40;
  const gapMs = opts.gapMs ?? 400;
  const clientFor = opts.clientFor ?? ((auth: unknown) => new GarminClient(auth as never));
  let removed = 0;
  let attempted = 0;
  const failed: CleanupOutcome['failed'] = [];

  if (athletes.length) {
    const { data: auths } = await supabase.from('athletes').select('id, garmin_auth').in('id', athletes.map((a) => a.athleteId));
    const authOf = new Map(((auths ?? []) as Array<{ id: string; garmin_auth: unknown }>).map((r) => [r.id, r.garmin_auth]));
    for (const a of athletes) {
      const auth = authOf.get(a.athleteId);
      if (!auth) {
        // No Garmin link any more: nothing we can take off the watch. Left as-is, reported.
        for (const w of a.workouts) failed.push({ athleteId: a.athleteId, deliveryId: w.deliveryId, error: 'No Garmin auth token' });
        continue;
      }
      const garmin = clientFor(auth);
      for (const w of a.workouts) {
        if (attempted >= maxDeletes) break;
        if (attempted > 0 && gapMs > 0) await wait(gapMs);
        attempted++;
        try {
          try {
            await garmin.deleteWorkout(w.garminWorkoutId);
          } catch (e) {
            if (!isGone(e)) throw e;
          }
          const { error } = await supabase.from('workout_deliveries').delete().eq('id', w.deliveryId);
          if (error) throw new Error(error.message);
          removed++;
        } catch (e) {
          failed.push({ athleteId: a.athleteId, deliveryId: w.deliveryId, error: e instanceof Error ? e.name : 'error' });
        }
      }
      await persistRefreshedGarminTokens(supabase, a.athleteId, garmin);
    }
  }
  const noAuth = failed.filter((f) => f.error === 'No Garmin auth token').length;
  const deferred = Math.max(0, total - attempted - noAuth);

  const outcome: CleanupOutcome = { status: 'applied', dryRun: false, weeks, athletes, removed, failed, deferred };
  if (opts.source === 'admin' || removed || failed.length) {
    console.log('[club-week-cleanup]', JSON.stringify({ source: opts.source ?? 'cron', weeks, athletes: athletes.length, removed, failed: failed.length, deferred }));
    await appendAudit(supabase, {
      at: new Date().toISOString(), by: opts.actor ?? null, source: opts.source ?? 'cron', weeks,
      athletes: athletes.length, removed, failed: failed.length, deferred,
    });
  }
  return outcome;
}

async function appendAudit(supabase: Db, entry: CleanupAuditEntry): Promise<void> {
  try {
    const list = await readSetting<CleanupAuditEntry[]>(supabase, CLEANUP_AUDIT_KEY, []);
    await writeSetting(supabase, CLEANUP_AUDIT_KEY, [...(Array.isArray(list) ? list : []), entry].slice(-AUDIT_KEEP));
  } catch (err) {
    console.warn('[club-week-cleanup] audit not kept', errorCode(err));
  }
}
