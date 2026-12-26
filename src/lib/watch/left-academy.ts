import type { GarminClient } from '@/lib/garmin/client';
import type { createServerClient } from '@/lib/supabase/server';
import { onEarlierAccount } from '@/lib/garmin/earlier-account';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { GOALS_TABLE } from '@/lib/academy/goal-server';
import { ENABLEMENTS_TABLE } from '@/lib/features/server';
import { personalDates } from '@/lib/plans/personal-week';
import { isManualPlan } from '@/lib/plans/scope-server';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { isYouthNow } from '@/lib/youth/world';

/**
 * AFTER SOMEBODY LEFT THE ACADEMY: the club's workout takes the place of their old coach's on the watch
 * (`watch_club_after_academy`, off; row 113, R46-04).
 *
 * They get the club's week again on every day, and what their old coach had sent for the same day stays beside it.
 * This takes that one off. It runs at the end of a send of the club's week that succeeded, so the club's workout is there
 * first; it asks Garmin for it once more before anything goes. It never changes the answer of the send, and never throws.
 *
 * It takes real workouts off a real watch, so every one of these has to be known, and one that was not read stops it all:
 *   · the switch: ONE personal row, of this runner, and no other person's. A role, squad, academy or club row is off;
 *   · the runner: `is_academy` is false now, and `is_youth` is false: under 21, empty and not read are all a no;
 *   · the day: after today, in Israel and by the runner's own phone, and this very send created a club workout and gave it that day. One
 *     found there from before does not count: it is in the runner's library, and they may have taken it off the day;
 *   · the workout: a confirmed delivery row of ours, of an academy week of theirs (never one written by hand), whose Garmin
 *     id is on no other row. What the runner made, a one-day session and a pack's library workout have no such row;
 *   · not run: no mark on the row, no activity from it, no run tied to that session of that week;
 *   · not a race: no race of theirs or of the club's calendar on that day, and no day written by hand;
 *   · it is on the account now, and a line in `client_events` says what is about to go.
 * A Garmin answer that is not clear ends it, with the row kept as it was.
 *
 * What went, for 90 days:
 *   select created_at, message from client_events where kind = 'watch_left_academy' order by created_at;
 *   plan and key say whose it was and which one: the coach's week stays in `weekly_plans`.
 *   taking_off = about to; removed = Garmin says it is gone; not_clear = asked, and not known: look at the account.
 */
export const LEFT_ACADEMY_FEATURE = 'watch_club_after_academy' as const;
export const LEFT_ACADEMY_KIND = 'watch_left_academy';

type Db = ReturnType<typeof createServerClient>;
type Account = Pick<GarminClient, 'verifyWorkoutOnAccount' | 'workoutExists' | 'deleteWorkout'>;
interface OldRow { id: string; plan_id: string; workout_date: string; workout_key: string | null; garmin_workout_id: string; status: string; error_message: string | null; device_confirmed_at: string | null }

/** The rows of a read. Not read = it throws, and nothing is taken off. `orNone`: a table that is not there holds nothing. */
async function rowsOf<T>(query: PromiseLike<{ data: unknown; error: unknown }>, orNone = false): Promise<T[]> {
  const { data, error } = await query;
  if (error && orNone && isMissingTable(error)) return [];
  if (error || !Array.isArray(data)) throw error ?? new Error('not a list');
  return data as T[];
}

/** One named account, and only by its own row. Two people with a row = nobody. */
async function isTheOne(db: Db, athleteId: string): Promise<boolean> {
  const rows = await rowsOf<{ scope_id: string; enabled: unknown }>(db.from(ENABLEMENTS_TABLE).select('scope_id, enabled').eq('feature', LEFT_ACADEMY_FEATURE).eq('scope_type', 'athlete'));
  const on = rows.filter((r) => r.enabled === true);
  return on.length === 1 && on[0].scope_id === athleteId;
}

/** The days between these two that hold a race of theirs, or of the club's calendar whoever goes to it. */
async function raceDays(db: Db, athleteId: string, first: string, last: string): Promise<Set<string>> {
  const [club, own, goal, candidates] = await Promise.all([
    rowsOf<{ date: string; end_date: string | null }>(db.from('events').select('date, end_date').eq('kind', 'race').gte('date', addDaysToDateStr(first, -14)).lte('date', last)),
    rowsOf<{ race_date: string }>(db.from('athlete_races').select('race_date').eq('athlete_id', athleteId), true),
    rowsOf<{ target_race_date: string | null }>(db.from(GOALS_TABLE).select('target_race_date').eq('athlete_id', athleteId), true),
    rowsOf<{ id: string }>(db.from('academy_candidates').select('id').eq('athlete_id', athleteId), true),
  ]);
  // Both, not the first that has one: the goal of now, and what they told the academy at the start.
  const told = candidates.length
    ? await rowsOf<{ target_race_date: string | null }>(db.from('academy_characterizations').select('target_race_date').in('candidate_id', candidates.map((c) => c.id)), true)
    : [];
  const days = new Set([...own.map((r) => r.race_date), ...[...goal, ...told].map((r) => r.target_race_date ?? '')].map((d) => String(d).slice(0, 10)));
  for (const e of club) {
    const end = String(e.end_date ?? e.date).slice(0, 10);
    for (let d = String(e.date).slice(0, 10), n = 0; n < 15 && (n === 0 || d <= end); d = addDaysToDateStr(d, 1), n++) days.add(d);
  }
  return days;
}

export interface AfterClubSend {
  supabase: Db;
  garmin: Account;
  athleteId: string;
  weekStartDate: string;
  /** The club's plan that was sent. */
  planId: string;
  /** What this send created and dated, by day. Never one it found there. */
  sent: ReadonlyArray<{ id: string; date: string }>;
  /** The runner's own date, when their phone said its zone. */
  today?: string;
}

/** The old coach's workouts that may go: everything the head of this file asks for, but for Garmin itself. Throws when not read. */
async function mayGo({ supabase: db, athleteId, weekStartDate, planId, sent, today }: AfterClubSend): Promise<OldRow[]> {
  const home = israelToday();
  const now = today && today > home ? today : home;
  const days = new Set(sent.map((s) => s.date).filter((d) => d > now));
  if (!days.size || !(await isTheOne(db, athleteId))) return [];

  const who = await rowsOf<{ id: string; is_academy: boolean | null; is_youth: boolean | null }>(db.from('athletes').select('id, is_academy, is_youth').eq('id', athleteId));
  if (who.length !== 1 || who[0].is_academy !== false || who[0].is_youth !== false || (await isYouthNow(db, athleteId))) return [];

  const plans = await rowsOf<{ id: string; athlete_id: string | null; original_input: string | null; parsed_workouts: unknown }>(
    db.from('weekly_plans').select('id, athlete_id, original_input, parsed_workouts').eq('athlete_id', athleteId).eq('week_start_date', weekStartDate));
  const byHand = plans.filter((p) => isManualPlan(p) || p.original_input === 'personal-workout');
  const old = new Set(plans.filter((p) => p.athlete_id === athleteId && p.id !== planId && !byHand.includes(p)).map((p) => p.id));
  if (!old.size) return [];
  for (const p of byHand) {
    const named = personalDates(p, weekStartDate);
    if (!named.length) return []; // it does not say which days are theirs, so each of them could be
    for (const d of named) days.delete(d);
  }
  if (!days.size) return [];

  const dates = [...days].sort();
  const ofTheDays = await rowsOf<OldRow>(db.from('workout_deliveries').select('id, plan_id, workout_date, workout_key, garmin_workout_id, status, error_message, device_confirmed_at').eq('athlete_id', athleteId).in('workout_date', dates));
  const fresh = new Set(sent.map((s) => s.id));
  const found = ofTheDays.map((r) => ({ ...r, workout_date: String(r.workout_date).slice(0, 10) }))
    .filter((r) => old.has(r.plan_id) && days.has(r.workout_date) && r.status === 'success' && !!r.garmin_workout_id && !!r.workout_key
      && !r.device_confirmed_at && !onEarlierAccount(r) && !fresh.has(r.garmin_workout_id));
  if (!found.length) return [];

  const ids = found.map((r) => r.garmin_workout_id);
  const [holders, runs, ties, races] = await Promise.all([
    rowsOf<{ garmin_workout_id: string }>(db.from('workout_deliveries').select('id, garmin_workout_id').in('garmin_workout_id', ids)),
    rowsOf<{ garmin_workout_id: string }>(db.from('athlete_activities').select('garmin_workout_id').eq('athlete_id', athleteId).in('garmin_workout_id', ids)),
    rowsOf<{ weekly_plan_id: string; workout_key: string }>(db.from('activity_plan_matches').select('weekly_plan_id, workout_key').eq('athlete_id', athleteId).in('weekly_plan_id', [...old])),
    raceDays(db, athleteId, dates[0], dates[dates.length - 1]),
  ]);
  return found.filter((r) => holders.filter((h) => h.garmin_workout_id === r.garmin_workout_id).length === 1
    && !runs.some((a) => String(a.garmin_workout_id) === r.garmin_workout_id)
    && !ties.some((t) => t.weekly_plan_id === r.plan_id && t.workout_key === r.workout_key)
    && !races.has(r.workout_date));
}

/** Takes them off, one by one. Returns the days one was taken off. Never throws. */
export async function clubAfterAcademy(o: AfterClubSend): Promise<string[]> {
  const gone: string[] = [];
  try {
    const seen = new Set<string>();
    for (const row of await mayGo(o)) {
      // The club's workouts of that day, read back from the account: every one of them.
      for (const s of o.sent) if (s.date === row.workout_date && !seen.has(s.id)) { await o.garmin.verifyWorkoutOnAccount(s.id); seen.add(s.id); }
      // Not there: the runner took it off, and there is nothing to do.
      if (!(await o.garmin.workoutExists(row.garmin_workout_id))) continue;

      const line = `day=${row.workout_date} key=${row.workout_key} plan=${row.plan_id} delivery=${row.id} garmin=${row.garmin_workout_id}`;
      const note = (what: string) => o.supabase.from('client_events').insert([{ kind: LEFT_ACADEMY_KIND, route: 'push-week', message: `${what} ${line}` }]);
      const { error: notKept } = await note('taking_off');
      if (notKept) throw notKept;

      let off = false;
      try {
        await o.garmin.deleteWorkout(row.garmin_workout_id);
        off = !(await o.garmin.workoutExists(row.garmin_workout_id));
      } catch (err) {
        noteSwallowed('watch.left-academy.garmin', err);
      }
      console.info(`[left-academy] ${off ? 'removed' : 'not_clear'} ${line}`);
      if (!off) { await note('not_clear'); break; }
      gone.push(row.workout_date);
      // The row says "on the watch", which is not true any more. The coach's week itself stays as it is.
      const { error: rowStays } = await o.supabase.from('workout_deliveries').delete().eq('id', row.id).eq('garmin_workout_id', row.garmin_workout_id);
      await note(rowStays ? 'removed row_stays' : 'removed');
    }
  } catch (err) {
    noteSwallowed('watch.left-academy', err);
  }
  return gone;
}
