import { errorCode } from '@/lib/errors/swallowed';
import { SEND_RUNNING, SEND_RUNNING_MESSAGE } from '@/lib/watch/send-lock';
import { oldStaysAnswer } from '@/lib/watch/old-stays';
import { refusedBody } from '@/lib/watch/refused-words';
import { PlanNotRead } from '@/lib/plans/given-plan';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { authError, requireAthlete } from '@/lib/auth-session';
import { COACH_ID } from '@/lib/constants';
import { getDisplayWeekStart } from '@/lib/plans/workout-parsing';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import { paceGroupKeyFor } from '@/lib/plans/pace-group';
import { phoneZoneOf, runnerDay } from '@/lib/watch/local-day';
import { loadOwnWeek, providerFor, pushOwnWeek } from '@/lib/watch/own-week';
import { needsPack } from '@/lib/watch/needs-pack';
import { missingForAthletes } from '@/lib/watch/missing';
import { MonitorNotRead } from '@/lib/watch/monitor-only';
import { EasyNotRead } from '@/lib/watch/easy-hold';
import { PacksNotRead } from '@/lib/plans/pack-key';
import { israelToday, addDaysToDateStr } from '@/lib/utils';
import { appleCandidates, deliverWeek, resolveWatchProvider, type WatchProvider } from '@/lib/watch';
import type { ParsedWorkout } from '@/lib/ai/types';
import { watchDays, type WatchDay } from '@/lib/watch/day-status';
import { internalErrorBody } from '@/lib/api-error';
import { notPackSend } from '@/lib/watch/pack-row';
import { ownOlder, withOlder } from '@/lib/watch/older-version';

/**
 * "Is this week's training actually on my watch?" — and, if it isn't, the one tap
 * that puts it there.
 *
 * ── Why this exists (bc77a4a2 + c1334a75) ────────────────────────────────────
 *
 * Every piece of this was already built and none of it was visible to the person
 * it is about. `workout_deliveries` has recorded, per athlete per date, whether
 * Garmin confirmed the workout — since the delivery code learned to refuse to say
 * "success" on anything less than a read-back off the account. But that table was
 * read only by coach and admin screens. The athlete, who is the one standing at
 * the start of a session with a watch that may or may not know what to do, had no
 * way to find out except by looking at the watch.
 *
 * ⚠️ SCOPE. This is the one route in the app that lets a non-staff caller cause a
 * write to a Garmin account, so the rule is absolute: **the athlete id comes from
 * the session and from nowhere else.** There is no id in the body, no id in the
 * query string, nothing to forge. `requireAthlete` also insists on an active club
 * member, so a session with no athlete row cannot reach the Garmin client at all.
 * A caller can therefore only ever act on themselves, which is why adding this
 * does not widen the service-role surface the rest of the API already runs on.
 *
 *   GET  → what the card shows: is Garmin connected, which of this week's dates
 *          Garmin has confirmed, and whether there's a plan at all.
 *   POST → push this week onto the caller's own account, then answer with the
 *          same shape GET does, so the card can redraw from one response.
 */

export const dynamic = 'force-dynamic';
// Two serial Garmin calls per workout plus a read-back. One athlete's week is a
// fraction of what the coach's whole-group push needs, but not a fraction of 15s.
export const maxDuration = 120;

interface WatchState {
  /** No Garmin account linked — a Strava-only athlete has no watch to put this on. */
  garminConnected: boolean;
  /** The plan week the answer is about, the same one the dashboard is displaying. */
  weekStartDate: string;
  hasPlan: boolean;
  /** Dates (YYYY-MM-DD) Garmin has CONFIRMED. 'pending' is deliberately not here. */
  onWatch: string[];
  /**
   * Per confirmed date: when it was last sent, whether a later send replaced an
   * earlier one, and whether a run came in stamped with it (lib/watch/day-status).
   * `onWatch` above stays for older bundles.
   */
  days: Record<string, WatchDay>;
  /**
   * Where this athlete's workouts go (lib/watch). 'apple' only for an athlete with
   * no Garmin link and a registered iPhone app; additive, nothing renders it yet.
   */
  provider: WatchProvider;
}

/**
 * The truthful read. `status: 'success'` only, because that is the only value
 * written after a workout was read back off the athlete's account — a 'pending'
 * row means a push started and we never confirmed it, and telling somebody their
 * session is on their watch when it might not be is the failure this whole
 * feature exists to prevent.
 */
async function readWatchState(
  supabase: ReturnType<typeof createServerClient>,
  athleteId: string,
  weekStartDate: string,
  hasPlan: boolean,
  garminConnected: boolean,
  provider: WatchProvider = 'garmin',
): Promise<WatchState> {
  const data = await readDeliveries(supabase, athleteId, weekStartDate);
  return watchState(data, weekStartDate, hasPlan, garminConnected, provider);
}

type DeliveryRow = { workout_date: string; created_at: string; device_confirmed_at: string | null; plan_id: string | null; workout_key: string | null };

/** The week's confirmed deliveries: needs only who and which week, so GET asks it alongside the rest. */
async function readDeliveries(
  supabase: ReturnType<typeof createServerClient>,
  athleteId: string,
  weekStartDate: string,
): Promise<DeliveryRow[]> {
  const weekEndStr = addDaysToDateStr(weekStartDate, 6);

  const { data, error } = await supabase
    .from('workout_deliveries')
    .select('workout_date, created_at, device_confirmed_at, plan_id, workout_key')
    .eq('athlete_id', athleteId)
    .eq('status', 'success')
    .gte('workout_date', weekStartDate)
    .lte('workout_date', weekEndStr);
  if (error) throw error; // not read is not "nothing was sent"
  // The days of their week: a library workout sent to the pack is beside them (lib/watch/pack-row.ts).
  return ((data || []) as DeliveryRow[]).filter(notPackSend);
}

function watchState(
  data: DeliveryRow[],
  weekStartDate: string,
  hasPlan: boolean,
  garminConnected: boolean,
  provider: WatchProvider,
): WatchState {
  return {
    garminConnected,
    weekStartDate,
    hasPlan,
    onWatch: [...new Set((data || []).map((r: { workout_date: string }) => r.workout_date))].sort(),
    days: watchDays(data || []),
    provider,
  };
}

export async function GET(request: Request) {
  try {
    const auth = await requireAthlete(request);
    if (!auth.ok) return authError(auth);

    // The deliveries need only who and which week, so they are read alongside the
    // row and the plan; the provider needs the row, so it comes after.
    const weekStartDate = getDisplayWeekStart(new Date());
    const [{ supabase, athlete, plan, kind, ownOnly, notRead }, deliveries] = await Promise.all([
      loadOwnWeek(auth.user.athleteId, weekStartDate),
      readDeliveries(createServerClient(), auth.user.athleteId, weekStartDate),
    ]);
    // "Could not be read" is not "no plan" (lib/plans/given-plan.ts).
    if (notRead) throw new PlanNotRead();
    // What was sent to them this week that is not on the watch (lib/watch/missing.ts) —
    // the feed's "השבוע בשעון" card. Apple has its own queue, so only Garmin is judged.
    // Read alongside the provider rather than after it (on every feed open): an Apple
    // answer just drops it. A read that failed is an error here too: the screens say nothing then,
    // where a guess says "missing" about a rest day or a session that was taken back.
    const [provider, missingAll, older] = await Promise.all([
      providerFor(supabase, athlete),
      // Whose pack this is was not read: what is missing is not known (null), and what is on the watch still is.
      athlete ? missingForAthletes([athlete], weekStartDate, israelToday(), supabase, { orThrow: true }).catch((e) => { if (e instanceof PacksNotRead || e instanceof MonitorNotRead || e instanceof EasyNotRead) return null; throw e; }) : null,
      // Is what was sent for a day an earlier version (lib/watch/older-version.ts). Off = nothing.
      ownOlder(supabase, { athlete, plan, weekStartDate }),
    ]);
    const found = athlete && provider !== 'apple' ? missingAll?.get(athlete.id) : undefined;
    // An academy-only trainee (or a youth) has no club week: with no week of their own, nothing is "missing".
    const missing = found && (!ownOnly || found.expected.length) ? { expected: found.expected, missing: found.missing, reason: found.reason, fixable: found.fixable } : null;

    const state = watchState(
      deliveries,
      weekStartDate,
      // A week with only one-day sessions has something on the watch too.
      !!plan || (missing?.expected.length ?? 0) > 0,
      // Never the token itself, not even a truncation of it — the credential is
      // encrypted at rest and a boolean is the whole of what a client needs.
      !!athlete?.garmin_auth,
      provider,
    );
    return NextResponse.json({
      ...state,
      days: withOlder(state.days, older),
      missing,
      // Marked "monitoring only": nothing goes to this watch, and the send button has nothing to do.
      ...(athlete && missingAll?.get(athlete.id)?.monitorOnly ? { monitorOnly: true } : {}),
      // The club's week is not sent to them before they choose a pack.
      ...(await needsPack(supabase, athlete as { group_id?: string | null } | null, kind) ? { choosePack: true } : {}),
    });
  } catch (error) {
    console.error('my-watch read error:', errorCode(error));
    return NextResponse.json({ error: 'Failed to read watch status' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAthlete(request);
    if (!auth.ok) return authError(auth);

    // The push itself is lib/watch/own-week.ts — a reconnect calls the same function.
    // The phone's own zone, when it sends one: what has passed goes by the day there.
    const result = await pushOwnWeek(auth.user.athleteId, undefined, { today: runnerDay(await phoneZoneOf(request)) });
    // 502 with a sentence the app shows, and the reason as the code (refused-words.ts).
    if (result.status === 'failed') return NextResponse.json(refusedBody(result.error), { status: 502 });
    if (result.status === SEND_RUNNING) return NextResponse.json({ error: SEND_RUNNING, message: SEND_RUNNING_MESSAGE }, { status: 409 });
    if (result.status !== 'ok') return NextResponse.json({ error: result.status }, { status: 409 });
    const { supabase, weekStartDate, athlete } = await loadOwnWeek(auth.user.athleteId, result.weekStartDate);
    if (!athlete) throw new PlanNotRead(); // it went out: "not known", never "Garmin is not connected"
    const provider = result.provider;

    // The fresh truth, read back rather than assumed, so the card redraws from
    // what `workout_deliveries` actually says after the push.
    const state = await readWatchState(supabase, auth.user.athleteId, weekStartDate, true, !!athlete?.garmin_auth, provider);
    // `days` is already the week's status here, so the days an earlier workout stayed on are `oldDays`.
    const { days: oldDays, ...old } = oldStaysAnswer(result.left, 'runner');
    return NextResponse.json({ ...state, ...old, ...(oldDays ? { oldDays } : {}) });
  } catch (error: any) {
    console.error('my-watch push error:', errorCode(error));
    return NextResponse.json(internalErrorBody('Failed to push to watch'), { status: 500 });
  }
}
