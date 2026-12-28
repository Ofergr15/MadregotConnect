import type { ParsedWorkout } from '@/lib/ai/types';
import type { StoredPaceProfile } from '@/lib/garmin/types';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { onEarlierAccount } from '@/lib/garmin/earlier-account';
import { isWhatWasSent } from '@/lib/garmin/watch-text';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { packCopies, packWeekForWatch, planKeys } from '@/lib/plans/pack-copies';
import { packKeyReader } from '@/lib/plans/pack-key';
import { personalDates } from '@/lib/plans/personal-week';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { isManualPlan } from '@/lib/plans/scope-server';
import { hasSteps, planDayKey } from '@/lib/plans/workout-parsing';
import { israelToday } from '@/lib/utils';
import { isYouthNow } from '@/lib/youth/world';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { isCalendarDate } from '@/lib/calendar-date';
import { sameOnWatch } from './changes';
import { aroundDay, isTheOne, raceDays, rowsOf, structureOf, type Account, type Db } from './left-academy';
import { SEND_LOCK_TTL_SEC, withSendLock } from './send-lock';
import { homeOf } from './session-day';

/**
 * A CANCELLED WORKOUT LEAVES THE WATCH (`watch_cancelled_off`, off; row 174).
 *
 * A coach takes a workout out of a week that was sent, and sends the week again. A send clears only the days it sends to, so the
 * emptied day keeps its old workout. This takes that one off, after a coach's send that succeeded. It never throws, and never sends.
 *
 * It takes real workouts off a real watch, so every one of these has to be known, and one that was not read stops it all:
 *   · the switch: ONE personal row, of this runner, and no other person's. A role, squad, pack, academy or club row is off;
 *   · the runner: `is_youth` is false, and a birth date that says 21 or more. With no birth date nothing goes;
 *   · THE STORED WEEK IS WHAT WAS SENT: the website sends the workouts of its own screen. When one this very send put there is not in
 *     the stored week, or not on record, nothing goes; and what this send put there never goes, whatever the week says. The same when
 *     a cancelled one was recorded less than SEND_LOCK_TTL_SEC ago, or it is not known when;
 *   · no send beside it: it holds all seven days of the week in the send lock, and with no lease it does nothing;
 *   · the week: stored, sent (never a draft: a week taken back keeps its workouts), not by hand, the newest one, and with a workout in it;
 *   · the workout: a confirmed delivery row of ours, of this plan and this runner, after today, whose session is in no pack's copy of
 *     the week any more, on its own day, with nothing planned there now (or, with `watch_second_workout` on for this runner, with
 *     only workouts that are other than it, each of them on the watch as the week says). Its Garmin id is on no other row. What the runner or
 *     somebody else made, a one-day session, a pack's library workout and another plan's have no such row;
 *   · not run: no mark on the row, no activity from it, no run tied to that session of that week;
 *   · not a race: no race of theirs or of the club's calendar on that day, and no day written by hand;
 *   · MOVED IS NOT CANCELLED: every coming session of the stored week has a confirmed row that says exactly what the week says now,
 *     and stands on its day in Garmin's calendar. One that does not, and nothing goes. The same workout on a day that is over stays;
 *   · Garmin's calendar has the old one on that day only;
 *   · a line in `client_events` says what is about to go, with its structure. Not written and read back = it stays.
 * The coach is told each day a workout went from (`gone`), and each day one stayed on (`left`). A Garmin answer that is not clear ends
 * it, with the row kept. The coach's next send
 * tries again. The clock never does: its own retry only says what is still there (`say`).
 *
 * What went, for 90 days:
 *   select created_at, message from client_events where kind = 'watch_cancelled_off' order by created_at;
 *   taking_off = about to; removed = Garmin says it is gone; not_clear = asked, and not known: look at the account;
 *   already_gone = Garmin did not have it any more, in the library or on the calendar, so only our row went;
 *   kept_unclear = not in the library, and the calendar has it or shows nothing of this week: whose account it is, is not known; kept_no_account = Garmin is not connected any more;
 *   kept_week = the week is not on the watch as it is stored, or the workout was sent only minutes ago; kept_moved = the same workout is on a day that is over;
 *   kept_day = not on its one day; kept_steps = steps we could not write down; kept_busy = another send holds the week, or no lease;
 *   kept_today = its day began while this ran.
 *   To put one back: what follows `workout=` is what `GarminClient.createWorkout` takes, and `day` is for `scheduleWorkout`.
 */
export const CANCELLED_OFF_FEATURE = 'watch_cancelled_off' as const;
export const CANCELLED_OFF_KIND = 'watch_cancelled_off';

export interface AfterCoachSend {
  supabase: Db;
  /** The account as it is after the send. Asked only when there is something to take off. */
  garmin: () => Promise<Account | null>;
  athleteId: string;
  paceProfile: StoredPaceProfile;
  paceTarget: boolean;
  weekStartDate: string;
  planId: string;
  /** The Garmin ids of what this send put there, or found there as it should be. */
  sent: readonly string[];
  /** The runner's own date, when their phone said its zone. */
  today?: string;
  /** `say`: nothing is taken off, only what is still there is answered. */
  mode: 'take' | 'say';
}

interface Row { id: string; plan_id: string; workout_date: string; workout_key: string | null; garmin_workout_id: string | null; status: string; error_message: string | null; device_confirmed_at: string | null; created_at: string | null; workout_data: unknown }
interface Plan { id: string; athlete_id: string | null; status: string | null; created_at: string | null; original_input: string | null; parsed_workouts: unknown }
type Session = ParsedWorkout & { date: string };
interface Found { rows: Array<Row & { garmin_workout_id: string }>; here: Array<{ id: string; date: string }>; ready: boolean; moved: Set<string> }

const PLAN_COLUMNS = 'id, athlete_id, status, created_at, original_input, parsed_workouts';
const byHand = (p: Plan) => isManualPlan(p) || p.original_input === 'personal-workout';

/** This runner's own copy of the stored week. null = not a week this can be sure about. */
async function sessionsOf(db: Db, plan: Plan, groupId: string | null, weekStart: string): Promise<Session[] | null> {
  const list = (plan.parsed_workouts as { workouts?: unknown } | null)?.workouts;
  let mine: ParsedWorkout[];
  if (plan.athlete_id) {
    if (!Array.isArray(list)) return null;
    mine = normalizeWorkoutParts({ workouts: list as ParsedWorkout[] }).workouts;
  } else {
    const copies = packCopies(plan.parsed_workouts);
    if (!copies) return null;
    mine = packWeekForWatch(copies, (await packKeyReader(db))(groupId));
  }
  const sessions = mine.filter(hasSteps);
  return sessions.length && sessions.every((w) => !!w.workoutKey) ? sessions.map((w) => ({ ...w, date: planDayKey(weekStart, w.dayOfWeek) })) : null;
}

/** The later of Israel's day and the runner's own; with no zone, Israel's. */
const dayNow = (today?: string) => { const home = israelToday(); return today && today > home ? today : home; };

/** The cancelled workouts that may go, but for Garmin itself and the log. null = none. Throws when not read. */
async function find(o: AfterCoachSend): Promise<Found | null> {
  const { supabase: db, athleteId, weekStartDate: week, planId, paceProfile } = o;
  const home = israelToday();
  const now = dayNow(o.today);
  const end = planDayKey(week, 6);
  if (end <= now) return null;

  const who = await rowsOf<{ id: string; group_id: string | null; is_youth: boolean | null; birth_date: string | null }>(db.from('athletes').select('id, group_id, is_youth, birth_date').eq('id', athleteId));
  if (who.length !== 1 || who[0].is_youth !== false || !isCalendarDate(String(who[0].birth_date ?? '').slice(0, 10)) || isUnder21(who[0], home) || (await isYouthNow(db, athleteId))) return null;

  const own = await rowsOf<Plan>(db.from('weekly_plans').select(PLAN_COLUMNS).eq('athlete_id', athleteId).eq('week_start_date', week));
  const sent = await rowsOf<Plan>(db.from('weekly_plans').select(PLAN_COLUMNS).eq('id', planId).eq('week_start_date', week));
  const plan = sent[0];
  if (sent.length !== 1 || (plan.athlete_id && plan.athlete_id !== athleteId) || byHand(plan) || !(PLAN_STATUSES as readonly string[]).includes(plan.status ?? '')) return null;
  const others = plan.athlete_id ? own : await rowsOf<Plan>(db.from('weekly_plans').select(PLAN_COLUMNS).is('athlete_id', null).eq('week_start_date', week));
  // A week that was built again is another row: the older one says nothing about what the runner should have.
  if (others.some((p) => p.id !== planId && !byHand(p) && String(p.created_at ?? '') >= String(plan.created_at ?? ''))) return null;
  const hands = new Set<string>();
  for (const p of own.filter(byHand)) {
    const named = personalDates(p, week);
    if (!named.length) return null; // it does not say which days are theirs, so each of them could be
    for (const d of named) hands.add(d);
  }

  const sessions = await sessionsOf(db, plan, who[0].group_id, week);
  if (!sessions) return null;
  const keys = planKeys(plan);
  const planned = new Set(sessions.map((s) => s.date));
  const all = (await rowsOf<Row>(db.from('workout_deliveries').select('id, plan_id, workout_date, workout_key, garmin_workout_id, status, error_message, device_confirmed_at, created_at, workout_data').eq('athlete_id', athleteId).eq('plan_id', planId)))
    .map((r) => ({ ...r, workout_date: String(r.workout_date).slice(0, 10) }))
    .filter((r): r is Row & { garmin_workout_id: string } => r.status === 'success' && !!r.garmin_workout_id && !!r.workout_key && !onEarlierAccount(r));
  const fresh = new Set(o.sent);
  // The club's week carries no pace alarms and no note of the coach's, as in the send itself.
  const mine = !!plan.athlete_id;
  const holds = (s: Session, data: unknown) => isWhatWasSent((text) => convertToGarminWorkout(s, paceProfile, { paceTarget: mine && o.paceTarget, text, note: mine }), data, sameOnWatch);
  // One of two: the day still has a workout. The one that is left may have another key now, so the old row must be none of the
  // day's by its words too; and that each that is left is there, by its own key, is `ready` below.
  const second = await isFeatureEnabled('watch_second_workout', athleteId, db);
  const taken = (r: Row) => planned.has(r.workout_date) && !(second && !sessions.some((s) => s.date === r.workout_date && holds(s, r.workout_data)));
  const old = all.filter((r) => {
    const day = homeOf(r.workout_key);
    return day !== null && planDayKey(week, day) === r.workout_date && r.workout_date > now && r.workout_date <= end
      && !keys.has(r.workout_key!) && !taken(r) && !hands.has(r.workout_date) && !r.device_confirmed_at && !fresh.has(r.garmin_workout_id);
  });
  if (!old.length) return null;

  const ids = all.map((r) => r.garmin_workout_id);
  const [holders, runs, ties, races] = await Promise.all([
    rowsOf<{ garmin_workout_id: string }>(db.from('workout_deliveries').select('id, garmin_workout_id').in('garmin_workout_id', old.map((r) => r.garmin_workout_id))),
    rowsOf<{ garmin_workout_id: string }>(db.from('athlete_activities').select('garmin_workout_id').eq('athlete_id', athleteId).in('garmin_workout_id', ids)),
    rowsOf<{ workout_key: string }>(db.from('activity_plan_matches').select('weekly_plan_id, workout_key').eq('athlete_id', athleteId).in('weekly_plan_id', [planId])),
    raceDays(db, athleteId, now, end),
  ]);
  const ran = (r: Row) => !!r.device_confirmed_at || runs.some((a) => String(a.garmin_workout_id) === r.garmin_workout_id) || ties.some((t) => t.workout_key === r.workout_key);
  const rows = old.filter((r) => holders.filter((h) => h.garmin_workout_id === r.garmin_workout_id).length === 1 && !ran(r) && !races.has(r.workout_date));
  if (!rows.length) return null;

  const here: Found['here'] = [];
  const over: Session[] = [];
  // Every workout of this send is on record, and in the stored week. If not, the week is not the one that was sent.
  let ready = o.sent.every((id) => all.some((r) => r.garmin_workout_id === id && keys.has(r.workout_key!)));
  // Put there a moment ago, by another request, or not known when: that send may be of a week this one did not see.
  if (!rows.every((r) => Date.parse(r.created_at ?? '') <= Date.now() - SEND_LOCK_TTL_SEC * 1000)) ready = false;
  for (const s of sessions.filter((x) => !hands.has(x.date))) {
    const its = all.filter((r) => r.workout_key === s.workoutKey && r.workout_date === s.date);
    const same = its.find((r) => holds(s, r.workout_data));
    if (s.date < home || its.some(ran)) { if (!same) over.push(s); } // over, or run: never sent again
    else if (same) here.push({ id: same.garmin_workout_id, date: s.date });
    else ready = false;
  }
  return {
    rows: rows.sort((a, b) => a.workout_date.localeCompare(b.workout_date)), here, ready,
    moved: new Set(rows.filter((r) => over.some((s) => holds(s, r.workout_data))).map((r) => r.id)),
  };
}

/** For the coach: the days one was taken off, and the days one is still there. */
export interface CancelledDays { gone: string[]; left: string[] }

/** Takes the cancelled workouts off, one by one. Never throws. */
export async function cancelledOff(o: AfterCoachSend): Promise<CancelledDays> {
  const left = new Set<string>();
  const gone = new Set<string>();
  const event = (message: string) => o.supabase.from('client_events').insert([{ kind: CANCELLED_OFF_KIND, route: 'push-week', athlete_id: o.athleteId, message }]);
  try {
    if (!(await isTheOne(o.supabase, o.athleteId, CANCELLED_OFF_FEATURE))) return { gone: [], left: [] };
    if (o.mode === 'say') return { gone: [], left: [...new Set((await find(o))?.rows.map((r) => r.workout_date))] };
    const week = [0, 1, 2, 3, 4, 5, 6].map((d) => planDayKey(o.weekStartDate, d));
    const out = await withSendLock(o.supabase, o.athleteId, week, () => take(o, left, gone, event), { must: true });
    if (out.busy) {
      for (const r of (await find(o))?.rows ?? []) { left.add(r.workout_date); await event(`kept_busy day=${r.workout_date} key=${r.workout_key} plan=${r.plan_id} delivery=${r.id}`); }
    }
  } catch (err) {
    noteSwallowed('watch.cancelled-off', err);
  }
  return { gone: [...gone].sort(), left: [...left].sort() };
}

async function take(o: AfterCoachSend, left: Set<string>, gone: Set<string>, event: (message: string) => PromiseLike<{ error: unknown }> & { select: (columns: string) => PromiseLike<{ data: unknown; error: unknown }> }): Promise<void> {
  const found = await find(o);
  if (!found) return;
  // Told, until Garmin itself says it is gone: whatever stops this on the way, the day is in the answer.
  for (const r of found.rows) left.add(r.workout_date);
  const lineOf = (r: Row) => `day=${r.workout_date} key=${r.workout_key} plan=${r.plan_id} delivery=${r.id} garmin=${r.garmin_workout_id}`;
  const stays = async (why: string, r: Row) => { console.info(`[cancelled-off] ${why} ${lineOf(r).replace(/ garmin=.*$/, '')}`); await event(`${why} ${lineOf(r)}`); };
  if (!found.ready) { for (const r of found.rows) await stays('kept_week', r); return; }

  const garmin = await o.garmin();
  if (!garmin) { for (const r of found.rows) await stays('kept_no_account', r); return; }
  for (const row of found.rows) {
    const done = () => { if (!found.rows.some((r) => r !== row && r.workout_date === row.workout_date)) left.delete(row.workout_date); };
    if (found.moved.has(row.id)) { await stays('kept_moved', row); continue; }
    const dropRow = () => o.supabase.from('workout_deliveries').delete().eq('id', row.id).eq('garmin_workout_id', row.garmin_workout_id);
    const there = await garmin.workoutExists(row.garmin_workout_id);
    const kept = structureOf(row.workout_data);
    if (!kept) { await stays('kept_steps', row); continue; }
    // Read now: everything the week holds is on its day, and the old one on its own and nowhere else.
    const calendar = await aroundDay(garmin, row.workout_date);
    const daysOf = (id: string) => calendar.filter((c) => c.workoutId === id).map((c) => c.date);
    if (found.here.some((s) => { const days = daysOf(s.id); return !days.includes(s.date) || days.includes(null); })) { await stays('kept_week', row); continue; }
    const at = daysOf(row.garmin_workout_id);
    // Not there: the runner took it off. Only our row goes, which says that it is, and not before the line that says so. "Not there" alone
    // is no proof: the calendar must not have it either, and must show the rest of the week, so that it is this account.
    if (!there) {
      if (at.length || !found.here.length) { await stays('kept_unclear', row); continue; }
      const { error: unsaid } = await event(`already_gone ${lineOf(row)} words_left_out=${kept.words ? 'yes' : 'no'} workout=${kept.workout}`);
      if (unsaid) throw unsaid;
      done();
      const { error: rowStays } = await dropRow();
      if (rowStays) await stays('row_stays', row);
      continue;
    }
    if (!at.length || at.some((d) => d !== row.workout_date)) { await stays('kept_day', row); continue; }

    // Read back: our row is the only other place that has it. Not in the console.
    const about = `taking_off ${lineOf(row)} words_left_out=${kept.words ? 'yes' : 'no'} workout=${kept.workout}`;
    const { data: written, error: notKept } = await event(about).select('message');
    if (notKept) throw notKept;
    if ((written as Array<{ message?: unknown }> | null)?.[0]?.message !== about) throw new Error('the workout was not kept, so it stays');

    // Midnight may have passed since the rows were read.
    if (row.workout_date <= dayNow(o.today)) { await stays('kept_today', row); continue; }
    let off = false;
    try {
      await garmin.deleteWorkout(row.garmin_workout_id);
      off = !(await garmin.workoutExists(row.garmin_workout_id));
    } catch (err) {
      noteSwallowed('watch.cancelled-off.garmin', err);
    }
    if (!off) { await stays('not_clear', row); return; }
    done();
    gone.add(row.workout_date);
    // The row says "on the watch", which is not true any more.
    const { error: rowStays } = await dropRow();
    await stays(rowStays ? 'removed row_stays' : 'removed', row);
  }
}
