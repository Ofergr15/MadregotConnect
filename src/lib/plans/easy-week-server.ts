import { dropPlanCopies } from '@/lib/plans/drop-copies';
import { isDeepStrictEqual } from 'node:util';
import { isUnder21 } from '@/lib/athletes/injury-right';
import { COACH_ID } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { ENABLEMENTS_TABLE, ENABLEMENT_AUDIT_TABLE } from '@/lib/features/server';
import { onThisAccount } from '@/lib/garmin/account-change';
import { staffMaySeePain } from '@/lib/feedback/pain';
import { GarminClient } from '@/lib/garmin/client';
import { shouldTellAthlete } from '@/lib/garmin/delivery-failure';
import { persistRefreshedGarminTokens } from '@/lib/garmin/persist-tokens';
import { isRunActivityType } from '@/lib/prs/pr-buckets';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import { activityLocalDateStr, addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { youthAthleteIds } from '@/lib/youth/world';
import { EASY_MARK, EASY_SWITCH, easyMarks } from '@/lib/watch/easy-hold';
import { pushOwnWeek } from '@/lib/watch/own-week';
import { firstOpenDay } from '@/lib/watch/local-day';
import { ranDeliveries } from '@/lib/watch/ran';
import { missingForAthletes } from '@/lib/watch/missing';
import { REPLACED_LATER } from '@/lib/watch/new-first';
import { readDaySession } from '@/lib/day-session/server';
import { startDaySessionSend } from '@/lib/day-session/watch';
import { whoOfTheseSees } from '@/lib/day-session/who-sees';
import { PACK_KEYS } from '@/lib/watch/pack-row';
import { EASY_TURN, withSendLock } from '@/lib/watch/send-lock';
import { clubRowsOf } from './by-hand';
import { checkDay, easyWeekBlob, endedOn, hasWorkout, infoOf, isReturned, isUnused, plannedRuns, returnedBlob, staffDays, unusedBlob, weeksFrom, type EasyDays, type EasyWeekInfo } from './easy-week';
import { personalDates } from './personal-week';
import { publishedOf } from './published-week';
import { isManualPlan } from './scope-server';

type Db = ReturnType<typeof createServerClient>;
interface Row { id: string; week_start_date: string; parsed_workouts: unknown; status: string | null }

/** Refused with nothing changed, and why. */
export class EasyWeekRefused extends Error {
  constructor(readonly code: 'already_on' | 'not_on' | 'has_personal' | 'watch_busy' | 'watch_not_cleared' | 'busy' | 'week_closed') { super(code); this.name = 'EasyWeekRefused'; }
}

/** The weeks could not be put back after a failure: the easy week goes on holding, for nothing may go to the watch by mistake. */
class WeeksHalfWritten extends Error { constructor(cause: unknown) { super('easy weeks half written', { cause }); this.name = 'WeeksHalfWritten'; } }

/** `sent`: every week with something in it went. `none`: no watch. `failed`: some of it did not go, and "send again" is offered. */
export type WatchSaid = 'sent' | 'none' | 'failed';

export interface EasyWeekState {
  on: boolean;
  from: string | null;
  checkOn: string | null;
  /** The day to look again has come. */
  due: boolean;
  days: EasyDays | null;
  runs: { done: number; planned: number };
  /** The last day `runs` covers: yesterday, today once today's easy run was run, never past the last week. null = none of its days yet. */
  countedTo: string | null;
  attended: number;
  /** The next easy run has no record of being sent to their Garmin, or a workout of the pack's is still there. Never with no Garmin connected. */
  notSent: boolean;
  /** They are back with the pack, and what that asks of the watch is not all done: "send again" does it (action 'send'). */
  backNotSent: boolean;
  /** What is still open at the watch and what to do about it, in words for staff. null = nothing. */
  note: string | null;
}

/** For staff, on the runner's page. No reason of the easy week in them. */
export const NOTES = {
  packLeft: 'בשעון נשאר אימון של הדבוקה. לחיצה על "לשלוח שוב" מורידה אותו.',
  easyLeft: 'הריצות הקלות עוד בשעון. אפשר לשלוח שוב מכאן. אם הן עדיין שם, צריך לחבר את Garmin מחדש באפליקציה, ואז הן יורדות.',
  easyLeftNoWatch: 'הריצות הקלות עוד בשעון. הן יורדות כשמחברים את Garmin מחדש באפליקציה.',
  backFailed: 'אימוני הדבוקה חזרו לשבוע, אבל לא כולם נשלחו לשעון. אפשר לשלוח שוב מכאן.',
  backNoWatch: 'אימוני הדבוקה חזרו לשבוע. הם יישלחו לשעון כשמחברים את Garmin באפליקציה.',
  backUnknown: 'עוד לא ידוע אם אימוני הדבוקה נשלחו לשעון. אפשר לנסות לפתוח את הדף שוב.',
  library: (dates: string[]) => `אימון מהספרייה שנשלח לדבוקה (${dates.join(', ')}) לא חזר לשעון. אפשר לשלוח אותו שוב ממסך הדבוקות.`,
} as const;

const orThrow = <T>(res: { data: T | null; error: unknown }): T => { if (res.error || res.data === null) throw res.error ?? new Error('no answer'); return res.data; };

async function ownRows(db: Db, athleteId: string, from: string): Promise<Row[]> {
  return orThrow(await db.from('weekly_plans').select('id, week_start_date, parsed_workouts, status').eq('coach_id', COACH_ID).eq('athlete_id', athleteId)
    .gte('week_start_date', from).order('created_at', { ascending: false })) as Row[];
}
const weekOf = (r: Pick<Row, 'week_start_date'>) => String(r.week_start_date).slice(0, 10);
const isEasy = (r: Pick<Row, 'parsed_workouts'>) => isManualPlan(r) && !!infoOf(r.parsed_workouts);
/** Something staff wrote for this runner stands in that week from `start` on: a race, a workout of their own. Never written over. */
export const staffWrote = (r: Pick<Row, 'week_start_date' | 'parsed_workouts'> & Partial<Row>, start: string) => isManualPlan(r) && (!isEasy(r) || staffDays(r.parsed_workouts, weekOf(r)).some((d) => d >= start));

/** The state row and its line in the log. A line that was not written is only logged: the state itself is what keeps a workout off a watch. */
async function writeMark(db: Db, athleteId: string, on: boolean, by: string | null, at: string): Promise<void> {
  const now = new Date().toISOString();
  const row = { feature: EASY_MARK, scope_type: 'athlete', scope_id: athleteId };
  const { error } = await db.from(ENABLEMENTS_TABLE).upsert({ ...row, enabled: on, set_by: by, set_at: at }, { onConflict: 'feature,scope_type,scope_id' });
  if (error) throw error;
  const logged = await db.from(ENABLEMENT_AUDIT_TABLE).insert({ ...row, enabled: on, previous: !on, set_by: by, set_by_name: null, set_at: now });
  if (logged.error) console.error('[easy-week] the change was not logged:', errorCode(logged.error));
}

async function clubWeeks(db: Db, weeks: string[]): Promise<Map<string, unknown>> {
  const rows = await clubRowsOf(db, weeks);
  return new Map(await Promise.all(weeks.map(async (w) => [w, (await publishedOf(db, w, rows.filter((r) => String(r.week_start_date).slice(0, 10) === w)))?.parsed ?? null] as const)));
}

/**
 * Writes the weeks from `start`, all or none: when one fails, those written before it are put back as they were (one that was not there becomes
 * nobody's plan). Each is `pushed`, so that a run of theirs is matched with it and not with the club's (match-athlete-activities.ts).
 */
async function writeWeeks(db: Db, athleteId: string, start: string, weeks: number, info: EasyWeekInfo): Promise<void> {
  const list = weeksFrom(start, weeks);
  const [mine, club] = await Promise.all([ownRows(db, athleteId, list[0]), clubWeeks(db, list)]);
  // Checked for all of them before the first is written: somebody's race is never written over.
  if (mine.some((r) => list.includes(weekOf(r)) && staffWrote(r, start))) throw new EasyWeekRefused('has_personal');
  const undo: Array<{ id: string; was: object }> = [];
  try {
    for (const week of list) await writeOne(week);
  } catch (err) {
    for (const u of undo) {
      const { error } = await db.from('weekly_plans').update(u.was).eq('id', u.id).eq('athlete_id', athleteId);
      if (error) throw new WeeksHalfWritten(err);
    }
    throw err;
  } finally { dropPlanCopies(); }

  async function writeOne(week: string): Promise<void> {
    const old = mine.find((r) => weekOf(r) === week && (isEasy(r) || isUnused(r.parsed_workouts)));
    const blob = easyWeekBlob(club.get(week), week, start, info, old && isEasy(old) ? old.parsed_workouts : null);
    if (old) {
      if (!orThrow(await db.from('weekly_plans').update({ parsed_workouts: blob, status: 'pushed' }).eq('id', old.id).eq('athlete_id', athleteId).select('id')).length) throw new Error('the week is not there any more');
      undo.push({ id: old.id, was: { parsed_workouts: old.parsed_workouts, status: old.status } });
    } else {
      const made = orThrow(await db.from('weekly_plans').insert({ coach_id: COACH_ID, athlete_id: athleteId, week_start_date: week, original_input: 'easy-week', parsed_workouts: blob, status: 'pushed' }).select('id').single()) as { id: string };
      undo.push({ id: made.id, was: { parsed_workouts: unusedBlob(blob, israelToday()), status: 'draft' } });
    }
  }
}

/**
 * "Send again". On an easy week: the easy runs onto the watch, and the pack's workouts off it. After a return: the easy runs that stayed off it, and
 * the pack's workouts onto it, unless they are not a runner of a pack any more (`pack` false). With the same one-at-a-time as the others.
 */
export const sendEasyWeeks = (db: Db, athleteId: string, pack = true): Promise<WatchSaid> => oneAtATime(db, athleteId, async () => {
  const mark = (await easyMarks(db, [athleteId], { sure: true })).get(athleteId);
  if (mark?.on) return sendAhead(db, athleteId);
  if (!mark?.clubFrom) throw new EasyWeekRefused('not_on');
  const owed = await sweepOwed(db, athleteId);
  if (!pack) return owed.left ? 'failed' : 'sent';
  return backAgain(db, athleteId, mark.clubFrom, owed);
});

/** What an easy week takes off the watch: the pack's workouts ahead, and easy runs an earlier one left there. */
async function clearFirst(db: Db, athleteId: string, rows: Row[]): Promise<void> {
  await takePackOff(db, athleteId, firstHeld(rows, israelToday()));
  if (await takeOff(db, athleteId, (await owedRows(db, athleteId)).rows, { owe: true })) throw new Error('Garmin has to be connected again');
}
const aheadRows = async (db: Db, athleteId: string): Promise<Row[]> =>
  (await ownRows(db, athleteId, planWeekStartOf(israelToday()))).filter((r) => isEasy(r) && !isReturned(r.parsed_workouts)).sort((a, b) => weekOf(a).localeCompare(weekOf(b)));

/** The easy runs still ahead, onto the watch, and off it every workout of the pack's that was sent ahead. */
async function sendAhead(db: Db, athleteId: string): Promise<WatchSaid> {
  const rows = await aheadRows(db, athleteId);
  let failed = false;
  let watch = true;
  for (const r of rows) {
    const out = await pushOwnWeek(athleteId, weekOf(r), { planId: r.id }).catch((err) => { console.error('[easy-week] a week did not go:', errorCode(err)); return { status: 'failed' as const, error: '' }; });
    if (out.status === 'garmin-not-connected') { watch = false; break; }
    if (out.status !== 'ok' && out.status !== 'no-workouts') failed = true;
  }
  await clearFirst(db, athleteId, rows).catch((err) => { console.error('[easy-week] a workout of the pack\'s may still be on the watch:', errorCode(err)); failed = true; });
  if (!watch) return 'none';
  return failed ? 'failed' : 'sent';
}

/**
 * One start, more weeks or return at a time for one runner, over all the servers: two at once would each write the weeks, and one could put back
 * what the other had just written. The second is refused and changes nothing. `must`: where the lease does not answer, nothing is done either.
 */
async function oneAtATime<T>(db: Db, athleteId: string, job: () => Promise<T>): Promise<T> {
  const out = await withSendLock(db, athleteId, [EASY_TURN], job, { must: true });
  if (out.busy) throw new EasyWeekRefused('busy');
  return out.value;
}

/**
 * Staff put a runner of a pack on an easy week. The hold is written FIRST: from that moment nothing of the pack's goes to their watch, also if
 * the rest fails. Then the weeks, then the watch, where the runs take the place of what was sent for those days.
 */
export const startEasyWeek = (db: Db, o: Parameters<typeof start>[1]): Promise<WatchSaid> => oneAtATime(db, o.athleteId, () => start(db, o));

async function start(db: Db, o: { athleteId: string; days: EasyDays; start: 'tomorrow' | 'next_week'; weeks: number; by: string | null }): Promise<WatchSaid> {
  const { athleteId } = o;
  const today = israelToday();
  const from = o.start === 'tomorrow' ? addDaysToDateStr(today, 1) : addDaysToDateStr(planWeekStartOf(today), 7);
  const before = (await easyMarks(db, [athleteId], { sure: true })).get(athleteId);
  if (before?.on) throw new EasyWeekRefused('already_on');
  const taken = (await ownRows(db, athleteId, planWeekStartOf(from))).some((r) => weeksFrom(from, o.weeks).includes(weekOf(r)) && staffWrote(r, from));
  if (taken) throw new EasyWeekRefused('has_personal');
  // "From next week": until then the pack's workouts are theirs, and go as before (easy-hold.ts goes by this date).
  await writeMark(db, athleteId, true, o.by, o.start === 'next_week' ? `${from}T10:00:00.000Z` : new Date().toISOString());
  try {
    await writeWeeks(db, athleteId, from, o.weeks, { days: o.days, from, checkOn: checkDay(from, o.weeks) });
  } catch (err) {
    // Nothing of it was written: they are not on an easy week, and the state is as it was. Not put back = it holds, and the page says so.
    if (!(err instanceof WeeksHalfWritten)) await writeMark(db, athleteId, false, o.by, before?.since ?? new Date(0).toISOString());
    throw err;
  }
  return sendAhead(db, athleteId);
}

/** More easy weeks with the same runs, after the last one that was written, or from tomorrow when that has passed. */
export const extendEasyWeek = (db: Db, o: Parameters<typeof extend>[1]): Promise<WatchSaid> => oneAtATime(db, o.athleteId, () => extend(db, o));

async function extend(db: Db, o: { athleteId: string; weeks: number; days?: EasyDays }): Promise<WatchSaid> {
  if (!(await easyMarks(db, [o.athleteId], { sure: true })).get(o.athleteId)?.on) throw new EasyWeekRefused('not_on');
  const tomorrow = addDaysToDateStr(israelToday(), 1);
  const last = (await ownRows(db, o.athleteId, '2000-01-01')).filter(isEasy).sort((a, b) => weekOf(b).localeCompare(weekOf(a)))[0];
  const info = last ? infoOf(last.parsed_workouts)! : null;
  const days = o.days ?? info?.days;
  // The start was cut after the hold and before the weeks: the runs have to be chosen.
  if (!days) throw new EasyWeekRefused('not_on');
  const next = info ? addDaysToDateStr(info.checkOn, 1) : tomorrow;
  const first = next > tomorrow ? next : tomorrow;
  await writeWeeks(db, o.athleteId, first, o.weeks, { days, from: info?.from ?? first, checkOn: checkDay(first, o.weeks) });
  return sendAhead(db, o.athleteId);
}

/**
 * ONE GIVEN WEEK of one runner, this one or the next, for the staff page of several (injured-pack-server.ts). Whoever is not on an easy week is put on
 * one from that week on; for whoever is, that week is written, over their easy week of it when there is one. This week: from tomorrow. The same runs
 * as they have = nothing is written and nothing is sent (`changed` false), so the same press again goes on from where it stopped.
 */
export const putEasyWeek = (db: Db, o: Parameters<typeof put>[1]): Promise<{ changed: boolean; watch: WatchSaid | null }> => oneAtATime(db, o.athleteId, () => put(db, o));

async function put(db: Db, o: { athleteId: string; week: string; days: EasyDays; by: string | null }): Promise<{ changed: boolean; watch: WatchSaid | null }> {
  const today = israelToday();
  const now = planWeekStartOf(today);
  const next = addDaysToDateStr(now, 7);
  const tomorrow = addDaysToDateStr(today, 1);
  const first = o.week > tomorrow ? o.week : tomorrow;
  const end = addDaysToDateStr(o.week, 6);
  if ((o.week !== now && o.week !== next) || first > end) throw new EasyWeekRefused('week_closed');
  const mark = (await easyMarks(db, [o.athleteId], { sure: true })).get(o.athleteId);
  if (!mark?.on) return { changed: true, watch: await start(db, { athleteId: o.athleteId, days: o.days, start: o.week === next ? 'next_week' : 'tomorrow', weeks: 1, by: o.by }) };
  // They begin after that week: until then the pack's workouts are theirs.
  if (mark.heldFrom && mark.heldFrom > end) throw new EasyWeekRefused('week_closed');
  // Of this easy week, and not of one that ended before it.
  const mine = (await ownRows(db, o.athleteId, '2000-01-01')).filter((r) => isEasy(r) && !isReturned(r.parsed_workouts) && (!mark.heldFrom || infoOf(r.parsed_workouts)!.checkOn >= mark.heldFrom));
  const there = mine.find((r) => weekOf(r) === o.week);
  if (there && isDeepStrictEqual(infoOf(there.parsed_workouts)!.days, o.days)) return { changed: false, watch: null };
  const infos = mine.map((r) => infoOf(r.parsed_workouts)!);
  const from = infos.map((i) => i.from).sort()[0] ?? first;
  const checkOn = [...infos.map((i) => i.checkOn), checkDay(first, 1)].sort().at(-1)!;
  await writeWeeks(db, o.athleteId, first, 1, { days: o.days, from, checkOn });
  return { changed: true, watch: await sendAhead(db, o.athleteId) };
}

interface Sent { superseded_at?: string | null; id: string; plan_id: string | null; workout_date: string; workout_key: string | null; garmin_workout_id: string | null; provider?: string | null; status: string | null; error_message?: string | null }
const dayOf = (r: Sent) => String(r.workout_date).slice(0, 10);

async function sentFrom(db: Db, athleteId: string, from: string): Promise<Sent[]> {
  const read = (more: string) => db.from('workout_deliveries').select(`id, plan_id, workout_date, workout_key, garmin_workout_id, status, error_message${more}`).eq('athlete_id', athleteId).gte('workout_date', from);
  const res = await read(', provider, superseded_at');
  // Before the Apple columns (migration 138).
  return orThrow(isMissingColumn(res.error) ? await read('') : res) as unknown as Sent[];
}

/**
 * These workouts, which WE put there for this runner, off their watch, with their rows. `auth`: the connection as it was, when the runner has just
 * been disconnected by leaving. Answers how many are still there because Garmin is not connected, or has to be connected again: `owe` keeps those
 * marked, for the next connection to take off (easyAfterConnect). Throws when another one may still be there.
 */
async function takeOff(db: Db, athleteId: string, rows: Sent[], o: { auth?: unknown; owe?: boolean } = {}): Promise<number> {
  if (!rows.length) return 0;
  const out = await withSendLock(db, athleteId, [...new Set(rows.map(dayOf))], async () => {
    const apple = rows.filter((r) => r.provider === 'apple').map((r) => r.id);
    if (apple.length) {
      const { error } = await db.from('workout_deliveries').update({ superseded_at: new Date().toISOString() }).in('id', apple).is('superseded_at', null);
      if (error) throw error;
    }
    const onGarmin = await onThisAccount(db, rows.filter((r) => r.provider !== 'apple' && r.garmin_workout_id));
    if (!onGarmin.length) return 0;
    const wait = async (left: Sent[]): Promise<number> => {
      if (o.owe) {
        const mark = (v: object) => db.from('workout_deliveries').update({ status: 'failed', error_message: REPLACED_LATER, ...v }).in('id', left.map((r) => r.id)).eq('athlete_id', athleteId);
        const res = await mark({ superseded_at: new Date().toISOString() });
        const { error } = isMissingColumn(res.error) ? await mark({}) : res;
        if (error) throw error;
      }
      return left.length;
    };
    const { data: who, error } = await db.from('athletes').select('garmin_auth').eq('id', athleteId).maybeSingle();
    if (error) throw error;
    const login = who?.garmin_auth ?? o.auth;
    if (!login) return wait(onGarmin);
    const garmin = new GarminClient(login as ConstructorParameters<typeof GarminClient>[0]);
    try {
      for (const [i, r] of onGarmin.entries()) {
        try { await garmin.deleteWorkout(r.garmin_workout_id!); } catch (err) {
          if (shouldTellAthlete((err as Error)?.message)) return await wait(onGarmin.slice(i));
          if (await garmin.workoutExists(r.garmin_workout_id!).catch(() => true)) throw new EasyWeekRefused('watch_not_cleared');
        }
        const gone = await db.from('workout_deliveries').delete().eq('id', r.id).eq('athlete_id', athleteId);
        if (gone.error) throw gone.error;
      }
      return 0;
    } finally {
      // Never back onto the row of somebody who was just disconnected.
      if (who?.garmin_auth) await persistRefreshedGarminTokens(db, athleteId, garmin);
    }
  }, { must: true });
  if (out.busy) throw new EasyWeekRefused('watch_busy');
  return out.value;
}

const isOwed = (r: Sent) => r.status === 'failed' && r.error_message === REPLACED_LATER && !!r.garmin_workout_id && !!r.plan_id;

/**
 * Easy runs of a week that ended, still on a Garmin that could not be reached then. Only an easy week leaves this mark on the row of a plan.
 * `ran`: the days of those that were run since. Such a row stays, for it is the run's only tie to its workout, and the pack's workout of that day
 * is not sent after it. From the first day a send still goes for: until the afternoon that is yesterday (lib/watch/local-day.ts).
 */
async function owedRows(db: Db, athleteId: string): Promise<{ rows: Sent[]; ran: Set<string> }> {
  const from = firstOpenDay();
  const all = (await sentFrom(db, athleteId, from)).filter(isOwed);
  if (!all.length) return { rows: [], ran: new Set() };
  const done = new Set((await ranDeliveries(db, athleteId, from, all.map(dayOf).sort().at(-1)!)).map((r) => r.id));
  return { rows: await onThisAccount(db, all.filter((r) => !done.has(r.id))), ran: new Set(all.filter((r) => done.has(r.id)).map(dayOf)) };
}

/** Those off the watch, after the return. It is done and stays done: one that Garmin did not take off is counted in `left`, and nothing else waits for it. */
async function sweepOwed(db: Db, athleteId: string): Promise<{ left: number; ran: Set<string> }> {
  let ran = new Set<string>();
  try {
    const owed = await owedRows(db, athleteId);
    ran = owed.ran;
    return { left: await takeOff(db, athleteId, owed.rows, { owe: true }), ran };
  } catch (err) {
    console.error('[easy-week] an easy run may still be on the watch after the return:', errorCode(err));
    return { left: 1, ran };
  }
}

/**
 * Every workout of the pack's that was sent ahead, from `from` on, also past the last week that was written: the club's weeks, one-day sessions,
 * a library workout, and the club's days inside a race week of theirs. What was written for this runner stays, and so does one that was run.
 */
async function packAhead(db: Db, athleteId: string, from: string): Promise<Sent[]> {
  // Taken off already, or not known to have got there: nothing to take off.
  const rows = (await sentFrom(db, athleteId, from)).filter((r) => (r.provider === 'apple' ? !r.superseded_at : !!r.garmin_workout_id) && !isOwed(r));
  if (!rows.length) return [];
  const ids = [...new Set(rows.flatMap((r) => r.plan_id ?? []))];
  const plans = new Map((ids.length ? orThrow(await db.from('weekly_plans').select('id, athlete_id, week_start_date, parsed_workouts').in('id', ids)) as Array<Row & { athlete_id: string | null }> : []).map((p) => [p.id, p]));
  const packs = rows.filter((r) => {
    if (!r.plan_id) return true;
    const plan = plans.get(r.plan_id);
    if (!plan) return false;
    if (plan.athlete_id !== athleteId) return true;
    const own = isManualPlan(plan) ? personalDates(plan, weekOf(plan)) : [];
    return own.length > 0 && !own.includes(dayOf(r));
  });
  if (!packs.length) return [];
  const ran = new Set((await ranDeliveries(db, athleteId, from, packs.map(dayOf).sort().at(-1)!)).map((r) => r.id));
  const left = packs.filter((r) => !ran.has(r.id));
  const garmin = await onThisAccount(db, left.filter((r) => r.provider !== 'apple'));
  return left.filter((r) => r.provider === 'apple' || garmin.includes(r));
}

/** Throws when one of them is, or may be, still there: the page then says so, and offers to send again. */
async function takePackOff(db: Db, athleteId: string, from: string): Promise<void> {
  if (await takeOff(db, athleteId, await packAhead(db, athleteId, from))) throw new Error('Garmin has to be connected again');
}

/** The first day whose workout is not the pack's, of the days still ahead. */
function firstHeld(rows: Row[], today: string): string {
  const first = rows.map((r) => infoOf(r.parsed_workouts)!.from).sort()[0] ?? addDaysToDateStr(today, 1);
  return first > today ? first : today;
}

/**
 * The easy runs ahead off the watch, and their weeks the pack's again. What staff wrote for a day of them stays, on the watch and in the week.
 * An easy run that waits for Garmin to be connected again is marked as owed.
 */
async function endWeeks(db: Db, athleteId: string, today: string, auth?: unknown): Promise<void> {
  const read = async () => (await ownRows(db, athleteId, planWeekStartOf(today))).filter(isEasy);
  let rows = await read();
  if (!rows.length) return;
  const written = new Map(rows.map((r) => [r.id, staffDays(r.parsed_workouts, weekOf(r))]));
  await takeOff(db, athleteId, (await sentFrom(db, athleteId, addDaysToDateStr(today, 1))).filter((s) => !!s.plan_id && !!written.get(s.plan_id) && !written.get(s.plan_id)!.includes(dayOf(s)) && !isOwed(s)), { auth, owe: true });
  // Read again: Garmin took its time, and the weeks are written from what they hold now. Staff's own writing waits for this lock (personal-week.ts).
  rows = await read();
  const club = await clubWeeks(db, [...new Set(rows.map(weekOf))]);
  try { for (const r of rows) {
    const blob = returnedBlob(r.parsed_workouts, club.get(weekOf(r)), weekOf(r), today);
    orThrow(await db.from('weekly_plans').update(blob ? { parsed_workouts: blob } : { parsed_workouts: unusedBlob(r.parsed_workouts, today), status: 'draft' }).eq('id', r.id).eq('athlete_id', athleteId).select('id'));
  } } finally { dropPlanCopies(); }
}

/** The hold is over: today was still the easy week's, or, when it had not begun, the pack's. */
const endMark = (db: Db, athleteId: string, by: string | null, heldFrom: string | null, today: string): Promise<void> =>
  writeMark(db, athleteId, false, by, heldFrom && heldFrom > today ? `${addDaysToDateStr(today, -1)}T10:00:00.000Z` : new Date().toISOString());

/**
 * Staff return the runner: from TOMORROW the pack's workouts are theirs again. The hold ends LAST, after the easy runs ahead are off the watch and
 * the weeks are the pack's: whatever fails before it leaves them on the easy week, and the same press goes on from there.
 */
export const returnToPack = (db: Db, o: Parameters<typeof giveBack>[1]): Promise<WatchSaid> => oneAtATime(db, o.athleteId, () => giveBack(db, o));

async function giveBack(db: Db, o: { athleteId: string; by: string | null }): Promise<WatchSaid> {
  const { athleteId } = o;
  const mark = (await easyMarks(db, [athleteId], { sure: true })).get(athleteId);
  if (!mark?.on) throw new EasyWeekRefused('not_on');
  const today = israelToday();
  await endWeeks(db, athleteId, today);
  await endMark(db, athleteId, o.by, mark.heldFrom, today);
  return backAgain(db, athleteId, addDaysToDateStr(today, 1), await sweepOwed(db, athleteId));
}

/** `left`: easy runs that are still on the watch, so it is not "sent" whatever else went. `ran`: days whose easy run was run: nothing more is sent for them. */
async function backAgain(db: Db, athleteId: string, clubFrom: string, owed: { left: number; ran: Set<string> }): Promise<WatchSaid> {
  const said = await packBack(db, athleteId, clubFrom, owed.ran);
  return owed.left && said === 'sent' ? 'failed' : said;
}

/** What the pack has ahead, onto the watch: this week and the next, a later one that went to the club already, and the one-day sessions sent meanwhile. */
async function packBack(db: Db, athleteId: string, clubFrom: string, ran: Set<string>): Promise<WatchSaid> {
  const today = israelToday();
  const now = planWeekStartOf(today);
  const next = addDaysToDateStr(now, 7);
  let said: WatchSaid = 'sent';
  const not = (what: string) => (err: unknown) => { console.error(`[easy-week] ${what}:`, errorCode(err)); said = 'failed'; };
  const later = await laterWeeksSent(db, next).catch((err) => { not('which later weeks went to the club was not read')(err); return [] as string[]; });
  const sessions = (await sessionsSentAhead(db, athleteId, clubFrom > today ? addDaysToDateStr(clubFrom, -1) : today).catch((err) => { not('the one-day sessions were not read')(err); return [] as Array<{ date: string; send: () => Promise<boolean> }>; })).filter((s) => !ran.has(s.date));
  // The day of the return and the one before stay as they are, whatever the phone's own date is. The day of a one-day session is that session's.
  const without = new Set([...ran, ...[today, addDaysToDateStr(today, -1)].filter((d) => d < clubFrom), ...sessions.map((s) => s.date)]);
  for (const week of [now, next, ...later]) {
    const out = await pushOwnWeek(athleteId, week, { without }).catch((err) => { not('the pack\'s week did not go')(err); return { status: 'failed' as const, error: '' }; });
    if (out.status === 'garmin-not-connected') return 'none';
    if (!['ok', 'no-plan', 'no-workouts'].includes(out.status)) said = 'failed';
  }
  for (const s of sessions) if (!(await s.send().catch((err) => { not('a one-day session did not go')(err); return false; }))) said = 'failed';
  return said;
}

/** Weeks after `next` that are on the club's watches already: nothing else would send them to this runner. */
async function laterWeeksSent(db: Db, next: string): Promise<string[]> {
  const plans = orThrow(await db.from('weekly_plans').select('id, week_start_date').eq('coach_id', COACH_ID).is('athlete_id', null).gt('week_start_date', next)) as Array<{ id: string; week_start_date: string }>;
  const went = await Promise.all(plans.map(async (p) => reached(await db.from('workout_deliveries').select('id').eq('plan_id', p.id).eq('status', 'success').limit(1))));
  return [...new Set(plans.filter((_p, i) => went[i]).map((p) => String(p.week_start_date).slice(0, 10)))].sort();
}

/** One row is enough: it reached somebody's watch. */
const reached = (res: { data: unknown[] | null; error: unknown }): boolean => orThrow(res).length > 0;

/** The one-day sessions of a coming day that went to the others' watches and are this runner's too. */
async function sessionsSentAhead(db: Db, athleteId: string, after: string): Promise<Array<{ date: string; send: () => Promise<boolean> }>> {
  const days = await db.from('day_sessions').select('session_date').gt('session_date', after).not('published_at', 'is', null);
  if (days.error && isMissingTable(days.error)) return [];
  const out: Array<{ date: string; send: () => Promise<boolean> }> = [];
  for (const date of (orThrow(days) as Array<{ session_date: string }>).map((r) => String(r.session_date).slice(0, 10)).sort()) {
    // Published and not sent to the watches is not theirs to have there either. A pack's library workout of that date is another thing.
    if (!reached(await db.from('workout_deliveries').select('id').eq('workout_date', date).is('plan_id', null).not('workout_key', 'like', PACK_KEYS).eq('status', 'success').limit(1))) continue;
    const { session } = await readDaySession(date);
    if (!session?.publishedAt || !session.steps.length || !(await whoOfTheseSees(db, [athleteId], date)).length) continue;
    out.push({ date, send: async () => { const s = await startDaySessionSend(session, [athleteId], null); await s.work; return !s.failed?.length; } });
  }
  return out;
}

/**
 * The easy week of somebody who is not a runner of a pack any more (joined the academy, left the club), or who is back in the club after leaving: it
 * ends, with the easy runs off the watch and the weeks the pack's. Nothing is sent: what they get next is what their new place sends.
 * Throws when it could not be done; then it goes on holding.
 */
export const endEasyWeek = (db: Db, o: { athleteId: string; by: string | null; auth?: unknown }): Promise<void> => oneAtATime(db, o.athleteId, async () => {
  const mark = (await easyMarks(db, [o.athleteId], { sure: true })).get(o.athleteId);
  if (!mark?.on) return;
  const today = israelToday();
  await endWeeks(db, o.athleteId, today, o.auth); // what is left there is taken off when Garmin is connected again
  await endMark(db, o.athleteId, o.by, mark.heldFrom, today);
});

/**
 * Garmin was connected again: what an easy week still owes this watch goes first, so that the send after it does not stand beside it. The easy runs
 * of a week that ended come off, and while one holds, so do the pack's workouts that stayed. Answers the days whose easy run was run after the
 * return: the pack's workout of such a day is not sent.
 */
export const easyAfterConnect = (db: Db, athleteId: string): Promise<Set<string>> => oneAtATime(db, athleteId, async () => {
  const mark = (await easyMarks(db, [athleteId], { sure: true })).get(athleteId);
  if (!mark?.on) return (await sweepOwed(db, athleteId)).ran;
  await clearFirst(db, athleteId, await aheadRows(db, athleteId));
  return new Set();
});

/** How long after a return the page still says what did not get to the watch. */
const BACK_TOLD_DAYS = 14;

/** The return itself is done and known: only this line about the watch is not. */
const notKnown = (err: unknown): Pick<EasyWeekState, 'backNotSent' | 'note'> => {
  console.error('[easy-week] what got to the watch after the return was not read:', errorCode(err));
  return { backNotSent: false, note: NOTES.backUnknown };
};

/** After the return: what is still open at the watch. Easy runs that stayed there, pack workouts that did not arrive, library workouts that nothing sends again. */
async function backState(db: Db, athleteId: string, clubFrom: string): Promise<Pick<EasyWeekState, 'backNotSent' | 'note'>> {
  const today = israelToday();
  if (clubFrom < addDaysToDateStr(today, -BACK_TOLD_DAYS)) return { backNotSent: false, note: null };
  const from = clubFrom > today ? clubFrom : today;
  const who = orThrow(await db.from('athletes').select('id, garmin_auth, is_academy, group_id, status').eq('id', athleteId).maybeSingle()) as { id: string; garmin_auth?: unknown; is_academy?: boolean | null; group_id?: string | null; status?: string | null };
  const inPack = !who.is_academy && !!who.group_id && who.status === 'active';
  const now = planWeekStartOf(today);
  const [owed, weeks, library] = await Promise.all([
    owedRows(db, athleteId),
    !inPack ? [] : Promise.all([now, addDaysToDateStr(now, 7)].map((w) => missingForAthletes([who], w, from, db, { orThrow: true }))),
    !inPack ? [] : libraryNotBack(db, who, from),
  ]);
  const missing = weeks.some((w) => !!w.get(athleteId)?.missing.some((d) => !owed.ran.has(d)));
  const said = owed.rows.length ? (who.garmin_auth ? NOTES.easyLeft : NOTES.easyLeftNoWatch) : missing ? (who.garmin_auth ? NOTES.backFailed : NOTES.backNoWatch) : null;
  const also = library.length ? NOTES.library(library.map((d) => `${Number(d.slice(8))}.${Number(d.slice(5, 7))}`)) : null;
  return { backNotSent: !!who.garmin_auth && (owed.rows.length > 0 || missing), note: [said, also].filter(Boolean).join(' ') || null };
}

/** The dates of library workouts that others in their pack have on the watch and they do not. */
async function libraryNotBack(db: Db, who: { id: string; group_id?: string | null }, from: string): Promise<string[]> {
  if (!who.group_id) return [];
  const rows = orThrow(await db.from('workout_deliveries').select('athlete_id, workout_date, workout_key').is('plan_id', null).like('workout_key', PACK_KEYS).eq('status', 'success').gte('workout_date', from).limit(1000)) as Array<{ athlete_id: string; workout_date: string; workout_key: string }>;
  if (!rows.length) return [];
  const pack = orThrow(await db.from('athletes').select('id').eq('group_id', who.group_id).in('id', [...new Set(rows.map((r) => r.athlete_id))])) as Array<{ id: string }>;
  const ids = new Set(pack.map((p) => p.id));
  // The item and its date; an Apple row has a part after them.
  const sent = (r: { workout_key: string }) => r.workout_key.split(':').slice(0, 3).join(':');
  const has = new Set(rows.filter((r) => r.athlete_id === who.id).map(sent));
  return [...new Set(rows.filter((r) => ids.has(r.athlete_id) && !has.has(sent(r))).map((r) => String(r.workout_date).slice(0, 10)))].sort();
}

export interface EasyDue { athleteId: string; name: string; checkOn: string | null }

/**
 * Club runners whose day to look again has come and nobody decided, the longest waiting first: for the staff home's "needs you". Empty for whoever
 * may not mark a club runner's injury, and never somebody under 21 or an academy trainee. Throws when it could not be read.
 */
export async function easyDue(db: Db, who: { athleteId: string | null; isSuperUser: boolean; roles: string[] }): Promise<EasyDue[]> {
  if (!staffMaySeePain(who, { isAcademy: false, academyCoachIds: [] })) return [];
  const { data, error } = await db.from(ENABLEMENTS_TABLE).select('scope_id').in('feature', [EASY_MARK]).eq('scope_type', 'athlete').eq('enabled', true).limit(1000);
  if (error && isMissingTable(error)) return [];
  const ids = [...new Set((orThrow({ data, error }) as Array<{ scope_id: string }>).map((r) => r.scope_id))];
  if (!ids.length) return [];
  const today = israelToday();
  const [people, plans, youth] = await Promise.all([
    db.from('athletes').select('id, name, is_academy, birth_date').in('id', ids),
    // The last week written says when. Newest first, so the 1,000 rows of one answer hold it for everybody.
    db.from('weekly_plans').select('athlete_id, week_start_date, parsed_workouts').eq('coach_id', COACH_ID).in('athlete_id', ids).order('week_start_date', { ascending: false }).limit(1000),
    youthAthleteIds(db),
  ]);
  if (youth.failed) throw new Error('who is under 21 was not read');
  const last = new Map<string, EasyWeekInfo>();
  for (const r of orThrow(plans) as Array<{ athlete_id: string; parsed_workouts: unknown }>) {
    const info = isManualPlan(r) && !isReturned(r.parsed_workouts) ? infoOf(r.parsed_workouts) : null;
    if (info && !last.has(r.athlete_id)) last.set(r.athlete_id, info);
  }
  return (orThrow(people) as Array<{ id: string; name: string | null; is_academy: boolean | null; birth_date: string | null }>)
    .filter((p) => p.is_academy !== true && !youth.ids.has(p.id) && !isUnder21(p, today))
    // No week of it is written: the start was cut in the middle, and it waits for a decision now.
    .map((p) => ({ athleteId: p.id, name: p.name?.trim() || '—', checkOn: last.get(p.id)?.checkOn ?? null }))
    .filter((p) => !p.checkOn || p.checkOn <= today)
    .sort((a, b) => (a.checkOn ?? '').localeCompare(b.checkOn ?? '') || a.name.localeCompare(b.name));
}

/** What the runner is told of their own. No reason, no day staff look again, no words for staff. */
export interface OwnEasyWeek {
  on: boolean;
  from: string | null;
  /** Today, when it is the first day the pack's workouts are theirs again. On that day only. */
  back?: string;
  /** With `back`: the pack's workouts are known to be on the watch, all that should be. */
  backOnWatch?: boolean;
  /** The last week that was written has passed, nobody decided, and nothing is written from this week on: this week's first and last day. */
  noRuns?: { from: string; to: string };
}

/** The runner's own card. `on` and `from` throw when not read; what is beside them is left out then, and while the switch is off. */
export async function ownEasyWeek(db: Db, athleteId: string): Promise<OwnEasyWeek> {
  const state = await easyWeekState(db, athleteId);
  const own: OwnEasyWeek = { on: state.on, from: state.from };
  try {
    if (!(await isFeatureEnabled(EASY_SWITCH, athleteId, db))) return own;
    return { ...own, ...(state.on ? await noRunsNow(db, athleteId, state) : await backToday(db, athleteId, state)) };
  } catch (err) {
    console.error('[easy-week] what the runner is told beside the easy week was not read:', errorCode(err));
    return own;
  }
}

/** Anything written for them from this week on, also a race or a workout of staff's, is not "no runs". */
async function noRunsNow(db: Db, athleteId: string, { checkOn }: EasyWeekState): Promise<Pick<OwnEasyWeek, 'noRuns'>> {
  const today = israelToday();
  if (!checkOn || checkOn >= today) return {};
  // The weeks read are of an earlier easy week: this one's are not written yet.
  const held = (await easyMarks(db, [athleteId], { sure: true })).get(athleteId)?.heldFrom;
  if (!held || checkOn < held) return {};
  const from = planWeekStartOf(today);
  const written = (await ownRows(db, athleteId, from)).some((r) => hasWorkout(r.parsed_workouts));
  return written ? {} : { noRuns: { from, to: addDaysToDateStr(from, 6) } };
}

async function backToday(db: Db, athleteId: string, { backNotSent, note }: EasyWeekState): Promise<Pick<OwnEasyWeek, 'back' | 'backOnWatch'>> {
  const today = israelToday();
  const mark = (await easyMarks(db, [athleteId], { sure: true })).get(athleteId);
  if (!mark || mark.on || mark.clubFrom !== today) return {};
  const yesterday = addDaysToDateStr(today, -1);
  const [who, rows, sent] = await Promise.all([
    db.from('athletes').select('is_academy, group_id, status').eq('id', athleteId).maybeSingle(),
    ownRows(db, athleteId, planWeekStartOf(yesterday)),
    sentFrom(db, athleteId, today),
  ]);
  const { is_academy, group_id, status } = orThrow(who) as { is_academy: boolean | null; group_id: string | null; status: string | null };
  // It ended because they are not a runner of a pack any more, or it was called off, that day or this one, before it began: nothing comes back.
  const ended = (r: Row, day: string, unused: boolean) => isUnused(r.parsed_workouts) === unused && endedOn(r.parsed_workouts) === day;
  const calledOff = rows.some((r) => endedOn(r.parsed_workouts) === today || ended(r, yesterday, true)) && !rows.some((r) => ended(r, yesterday, false));
  if (is_academy || !group_id || status !== 'active' || calledOff) return {};
  // After a return the pack's workouts go under the runner's own week, which holds both: a day that is the runner's own there is not the pack's.
  const own = new Map(rows.map((r) => [r.id, personalDates(r, weekOf(r))]));
  // An Apple row that another took the place of keeps its 'success'; the new one is there only once the phone took it.
  const packs = sent.filter((d) => !d.superseded_at && !(d.plan_id && own.get(d.plan_id)?.includes(dayOf(d))));
  const arrived = packs.some((d) => d.status === 'success') && !packs.some((d) => d.provider === 'apple' && d.status !== 'success');
  return { back: today, backOnWatch: arrived && !backNotSent && note === null };
}

/** What staff see. Throws when it could not be read. */
export async function easyWeekState(db: Db, athleteId: string): Promise<EasyWeekState> {
  const none: EasyWeekState = { on: false, from: null, checkOn: null, due: false, days: null, runs: { done: 0, planned: 0 }, countedTo: null, attended: 0, notSent: false, backNotSent: false, note: null };
  const mark = (await easyMarks(db, [athleteId], { sure: true })).get(athleteId);
  if (!mark?.on) return mark?.clubFrom ? { ...none, ...(await backState(db, athleteId, mark.clubFrom).catch(notKnown)) } : none;
  const today = israelToday();
  const all = (await ownRows(db, athleteId, '2000-01-01')).filter((r) => isEasy(r) && !isReturned(r.parsed_workouts)).sort((a, b) => weekOf(a).localeCompare(weekOf(b)));
  const info = all.length ? infoOf(all[all.length - 1].parsed_workouts) : null;
  if (!info) return { ...none, on: true, due: true, notSent: true };
  const rows = all.filter((r) => infoOf(r.parsed_workouts)?.from === info.from);
  const planned = plannedRuns(rows, addDaysToDateStr(info.checkOn, 1));
  const next = planned.find((d) => d > today);
  const [acts, came, sent, who, packLeft] = await Promise.all([
    db.from('athlete_activities').select('activity_type, start_time, distance').eq('athlete_id', athleteId).gte('start_time', `${info.from}T00:00:00Z`),
    db.from('pack_attendance').select('session_date').eq('athlete_id', athleteId).eq('status', 'present').gte('session_date', info.from).lte('session_date', today),
    next ? db.from('workout_deliveries').select('id').eq('athlete_id', athleteId).in('plan_id', rows.map((r) => r.id)).eq('workout_date', next).in('status', ['pending', 'success']) : { data: [{}], error: null },
    db.from('athletes').select('garmin_auth').eq('id', athleteId).maybeSingle(),
    packAhead(db, athleteId, firstHeld(all.filter((r) => weekOf(r) >= planWeekStartOf(today)), today)),
  ]);
  if (who.error) throw who.error;
  const ran = new Set((orThrow(acts) as Array<{ activity_type: string | null; start_time: string; distance: number | null }>).filter((a) => Number(a.distance) > 0 && isRunActivityType(a.activity_type)).map((a) => activityLocalDateStr(a.start_time)));
  const attended = came.error && isMissingTable(came.error) ? [] : orThrow(came) as Array<{ session_date: string }>;
  const soFar = planned.filter((d) => d < today || (d === today && ran.has(d)));
  const yesterday = addDaysToDateStr(today, -1);
  const last = [soFar.at(-1) ?? '', yesterday < info.checkOn ? yesterday : info.checkOn].sort()[1];
  return {
    on: true, from: info.from, checkOn: info.checkOn, due: today >= info.checkOn, days: info.days,
    runs: { done: soFar.filter((d) => ran.has(d)).length, planned: soFar.length },
    countedTo: last < info.from ? null : last,
    attended: new Set(attended.map((r) => String(r.session_date).slice(0, 10))).size,
    notSent: !!who.data?.garmin_auth && (packLeft.length > 0 || !(orThrow(sent) as unknown[]).length),
    backNotSent: false,
    note: who.data?.garmin_auth && packLeft.length ? NOTES.packLeft : null,
  };
}
