import type { GarminClient } from '@/lib/garmin/client';
import type { createServerClient } from '@/lib/supabase/server';
import { END_CONDITION_MAP, STEP_TYPE_MAP } from '@/lib/garmin/converter';
import type { GarminWorkoutStep } from '@/lib/garmin/types';
import { onEarlierAccount } from '@/lib/garmin/earlier-account';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { GOALS_TABLE } from '@/lib/academy/goal-server';
import type { FeatureKey } from '@/lib/features/flags';
import { ENABLEMENTS_TABLE } from '@/lib/features/server';
import { personalDates } from '@/lib/plans/personal-week';
import { isManualPlan } from '@/lib/plans/scope-server';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { isYouthNow } from '@/lib/youth/world';
import { settled } from '@/lib/athletes/away';
import { readAway } from '@/lib/athletes/away-server';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { isCalendarDate } from '@/lib/calendar-date';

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
 *   · the runner: `is_academy` is false now, and `is_youth` is false: under 21, empty and not read are all a no. Not 21 yet by
 *     the birth date is a no too; with no birth date the mark alone decides, and the line says `birth=unknown`;
 *   · not injured and not on a break, today or on the day of the workout: the club's week may be harder than their coach's;
 *   · the day: after today, in Israel and by the runner's own phone, and this very send created a club workout and gave it that day. One
 *     found there from before does not count: it is in the runner's library, and they may have taken it off the day;
 *   · the workout: a confirmed delivery row of ours, of an academy week of theirs (never one written by hand), whose Garmin
 *     id is on no other row. What the runner made, a one-day session and a pack's library workout have no such row;
 *   · not run: no mark on the row, no activity from it, no run tied to that session of that week;
 *   · not a race: no race of theirs or of the club's calendar on that day, and no day written by hand;
 *   · it is on the account now, and Garmin's own calendar has the club's workout on that day and the old one on that day only, in that
 *     month and the ones beside it. One the runner moved, an entry of either with no day, or a month that was not read, keeps both;
 *   · a line in `client_events` says what is about to go, with the structure of the workout (`structureOf`): our row is deleted
 *     after it. It is the runner's row, so deleting the person deletes it (lib/admin/purge-athlete). Not written = it stays.
 * A Garmin answer that is not clear ends it, with the row kept as it was.
 *
 * What went, for 90 days:
 *   select created_at, message from client_events where kind = 'watch_left_academy' order by created_at;
 *   plan and key say whose it was and which one: the coach's week stays in `weekly_plans`.
 *   To put one back: what follows `workout=` is what `GarminClient.createWorkout` takes, and `day` is for `scheduleWorkout`. Its name
 *   is never in the line. words_left_out=yes: it had a note or texts of steps too (a heart rate is one). They are in the coach's week.
 *   kept_day = not on the days it should be on, kept_steps = steps we could not write down: both stay;
 *   taking_off = about to; removed = Garmin says it is gone; not_clear = asked, and not known: look at the account.
 */
export const LEFT_ACADEMY_FEATURE = 'watch_club_after_academy' as const;
export const LEFT_ACADEMY_KIND = 'watch_left_academy';

export type Db = ReturnType<typeof createServerClient>;
export type Account = Pick<GarminClient, 'verifyWorkoutOnAccount' | 'workoutExists' | 'workoutsInMonthOf' | 'deleteWorkout'>;
interface OldRow { id: string; plan_id: string; workout_date: string; workout_key: string | null; garmin_workout_id: string; status: string; error_message: string | null; device_confirmed_at: string | null; workout_data: unknown }

/** The rows of a read. Not read = it throws, and nothing is taken off. `orNone`: a table that is not there holds nothing. */
export async function rowsOf<T>(query: PromiseLike<{ data: unknown; error: unknown }>, orNone = false): Promise<T[]> {
  const { data, error } = await query;
  if (error && orNone && isMissingTable(error)) return [];
  if (error || !Array.isArray(data)) throw error ?? new Error('not a list');
  return data as T[];
}

/** A pace inside a text, "4:30" or "4:30-4:40": the only part of a step's text that is kept. */
const PACES = /(?<![\d:.])(?:[2-9]|1[0-2]):[0-5]\d(?:\s*[-–]\s*(?:[2-9]|1[0-2]):[0-5]\d)?(?![\d:])/g;
const OUR_NAME = 'Madregot';
const OUR_NOTE = 'Added by Madregot app';
const RUNNING = { sportTypeId: 1, sportTypeKey: 'running' };

/**
 * The workout for the log: its structure alone, built again from our own words and the numbers in it. No name, note or text of a
 * step goes in, whoever wrote it: they can hold a name, or something about somebody's health. `words`: some were left out beside
 * the name, which always is. null = a kind of step, end or target that we do not send: it could not be put back, so it stays.
 */
export function structureOf(data: unknown): { workout: string; words: boolean } | null {
  const { description, workoutSegments } = (data ?? {}) as { description?: unknown; workoutSegments?: unknown };
  const segment = Array.isArray(workoutSegments) && workoutSegments.length === 1 ? (workoutSegments[0] as { workoutSteps?: unknown } | null) : null;
  let words = typeof description === 'string' && description !== '' && description !== OUR_NOTE;
  const number = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const stepsOf = (list: unknown): object[] | null => {
    if (!Array.isArray(list) || !list.length) return null;
    const steps = list.map(stepOf);
    return steps.includes(null) ? null : (steps as object[]);
  };
  const stepOf = (raw: unknown): object | null => {
    const s = (raw ?? {}) as Partial<GarminWorkoutStep>;
    const place = { stepId: number(s.stepId), stepOrder: number(s.stepOrder), childStepId: number(s.childStepId) ?? null };
    const paced = s.targetType?.workoutTargetTypeKey === 'pace.zone';
    if (!paced && s.targetType?.workoutTargetTypeKey !== 'no.target') return null;
    const target = paced
      ? { targetType: { workoutTargetTypeId: 6, workoutTargetTypeKey: 'pace.zone' }, targetValueOne: number(s.targetValueOne), targetValueTwo: number(s.targetValueTwo) }
      : { targetType: { workoutTargetTypeId: 1, workoutTargetTypeKey: 'no.target' } };
    const text = typeof s.description === 'string' ? s.description.trim() : '';
    const paces = (text.match(PACES) ?? []).join(' ');
    if (text !== paces) words = true;
    const said = paces ? { description: paces } : {};
    if (s.type === 'RepeatGroupDTO') {
      const [times, workoutSteps] = [number(s.numberOfIterations), stepsOf(s.workoutSteps)];
      if (!times || !workoutSteps) return null;
      return {
        type: s.type, ...place, stepType: { stepTypeId: 6, stepTypeKey: 'repeat' }, endCondition: { conditionTypeId: 7, conditionTypeKey: 'iterations' },
        numberOfIterations: times, endConditionValue: times, smartRepeat: false, ...target, ...said, workoutSteps,
      };
    }
    const stepType = Object.values(STEP_TYPE_MAP).find((x) => x.stepTypeKey === s.stepType?.stepTypeKey);
    const endCondition = Object.values(END_CONDITION_MAP).find((x) => x.conditionTypeKey === s.endCondition?.conditionTypeKey);
    if (s.type !== 'ExecutableStepDTO' || !stepType || !endCondition) return null;
    return { type: s.type, ...place, stepType, endCondition, endConditionValue: number(s.endConditionValue), ...target, ...said };
  };
  const workoutSteps = stepsOf(segment?.workoutSteps);
  if (!workoutSteps) return null;
  return { words, workout: JSON.stringify({ workoutName: OUR_NAME, description: OUR_NOTE, sportType: RUNNING, workoutSegments: [{ segmentOrder: 1, sportType: RUNNING, workoutSteps }] }) };
}

/** The runner's own calendar in the month of this day and in the ones before and after it, that month last. One not read = it throws. */
export async function aroundDay(garmin: Account, day: string): Promise<Array<{ workoutId: string; date: string | null }>> {
  const middle = `${day.slice(0, 7)}-15`;
  const all: Array<{ workoutId: string; date: string | null }> = [];
  for (const d of [addDaysToDateStr(middle, -30), addDaysToDateStr(middle, 30), day]) all.push(...await garmin.workoutsInMonthOf(d));
  return all;
}

/** One named account, and only by its own row. Two people with a row = nobody. */
export async function isTheOne(db: Db, athleteId: string, feature: FeatureKey = LEFT_ACADEMY_FEATURE): Promise<boolean> {
  const rows = await rowsOf<{ scope_id: string; enabled: unknown }>(db.from(ENABLEMENTS_TABLE).select('scope_id, enabled').eq('feature', feature).eq('scope_type', 'athlete'));
  const on = rows.filter((r) => r.enabled === true);
  return on.length === 1 && on[0].scope_id === athleteId;
}

/** The days between these two that hold a race of theirs, or of the club's calendar whoever goes to it. */
export async function raceDays(db: Db, athleteId: string, first: string, last: string): Promise<Set<string>> {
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

/** The old coach's workouts that may go: everything the head of this file asks for, but for Garmin itself and the log. Throws when not read. */
async function mayGo({ supabase: db, athleteId, weekStartDate, planId, sent, today }: AfterClubSend): Promise<Array<OldRow & { noBirth: boolean }>> {
  const home = israelToday();
  const now = today && today > home ? today : home;
  const days = new Set(sent.map((s) => s.date).filter((d) => d > now));
  if (!days.size || !(await isTheOne(db, athleteId))) return [];

  const who = await rowsOf<{ id: string; is_academy: boolean | null; is_youth: boolean | null; birth_date: string | null }>(db.from('athletes').select('id, is_academy, is_youth, birth_date').eq('id', athleteId));
  if (who.length !== 1 || who[0].is_academy !== false || who[0].is_youth !== false || isUnder21(who[0], home) || (await isYouthNow(db, athleteId))) return [];
  const noBirth = !isCalendarDate(String(who[0].birth_date ?? '').slice(0, 10));

  const away = await readAway(db, [athleteId]);
  if (away?.length !== 1) throw new Error('whether they are injured or on a break was not read');
  const isOut = (day: string) => settled(away[0], day).availability !== 'active';
  if (isOut(home) || isOut(now)) return [];
  for (const d of [...days]) if (isOut(d)) days.delete(d);
  if (!days.size) return [];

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
  const ofTheDays = await rowsOf<OldRow>(db.from('workout_deliveries').select('id, plan_id, workout_date, workout_key, garmin_workout_id, status, error_message, device_confirmed_at, workout_data').eq('athlete_id', athleteId).in('workout_date', dates));
  const fresh = new Set(sent.map((s) => s.id));
  const found = ofTheDays.map((r) => ({ ...r, noBirth, workout_date: String(r.workout_date).slice(0, 10) }))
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

      const line = `day=${row.workout_date} key=${row.workout_key} plan=${row.plan_id} delivery=${row.id} garmin=${row.garmin_workout_id}${row.noBirth ? ' birth=unknown' : ''}`;
      const said = line.replace(/ garmin=\S*/, '');
      const event = (message: string) => o.supabase.from('client_events').insert([{ kind: LEFT_ACADEMY_KIND, route: 'push-week', athlete_id: o.athleteId, message }]);
      const note = (what: string) => event(`${what} ${line}`);
      const stays = async (why: string) => { console.info(`[left-academy] ${why} ${said}`); await note(why); };

      const kept = structureOf(row.workout_data);
      if (!kept) { await stays('kept_steps'); continue; }
      // The runner's own calendar, read now: each of the club's workouts is on that day, and the old one there and nowhere else.
      const calendar = await aroundDay(o.garmin, row.workout_date);
      const daysOf = (id: string) => calendar.filter((c) => c.workoutId === id).map((c) => c.date);
      const old = daysOf(row.garmin_workout_id);
      const clubs = o.sent.filter((s) => s.date === row.workout_date).map((s) => daysOf(s.id));
      if (!old.length || old.some((d) => d !== row.workout_date) || clubs.some((days) => !days.includes(row.workout_date) || days.includes(null))) { await stays('kept_day'); continue; }

      // Read back: our row is the only other place that has it. Not in the console.
      const about = `taking_off ${line} words_left_out=${kept.words ? 'yes' : 'no'} workout=${kept.workout}`;
      const { data: written, error: notKept } = await event(about).select('message');
      if (notKept) throw notKept;
      if ((written as Array<{ message?: unknown }> | null)?.[0]?.message !== about) throw new Error('the workout was not kept, so it stays');

      let off = false;
      try {
        await o.garmin.deleteWorkout(row.garmin_workout_id);
        off = !(await o.garmin.workoutExists(row.garmin_workout_id));
      } catch (err) {
        noteSwallowed('watch.left-academy.garmin', err);
      }
      console.info(`[left-academy] ${off ? 'removed' : 'not_clear'} ${said}`);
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
