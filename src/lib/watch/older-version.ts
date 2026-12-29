import { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { mainWorkoutOf } from '@/lib/academy/trainee-today';
import { readDaySession } from '@/lib/day-session/server';
import { errorCode } from '@/lib/errors/swallowed';
import { isFeatureEnabled } from '@/lib/features/server';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { isWhatWasSent, type EarlierWords } from '@/lib/garmin/watch-text';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { clubDaysByPack, packCopies, packWeekForWatch } from '@/lib/plans/pack-copies';
import { tellsClubWorkoutsApart } from '@/lib/plans/day-sessions';
import type { PaceGroupKey } from '@/lib/plans/pace-group';
import { packKeyReader, packReaders } from '@/lib/plans/pack-key';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { pickPlan } from '@/lib/plans/scope';
import { isManualPlan } from '@/lib/plans/scope-server';
import type { PlanWatchStatus } from '@/lib/plans/watch-status';
import { hasSteps, planDayKey } from '@/lib/plans/workout-parsing';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { daySessionWorkouts, stable } from './changes';
import { firstOpenDay } from './local-day';
import { withSentPacks } from './own-pack';
import { movedFrom, nowKeyMark } from './session-day';

/**
 * WHAT WAS SENT FOR A DAY IS AN EARLIER VERSION (`native_watch_older_version`, off; read by app 48).
 *
 * `olderVersion` on a day of GET /api/my-watch, and `olderDays` on a runner of GET /api/plans/watch-status. Reads only.
 * Every delivery keeps what it put on the watch, so that is set beside what the same runner would be sent now, as
 * ./changes does for "update the watches". Only the steps count: they are what a runner is told to do. The workout's note
 * and its name do not, and neither does the pace alarm, which is a setting of the send.
 *
 * An answer is `true`, `false`, or none. None = not known, or not a question of versions, and the field is then left out:
 *   · the plan is a draft now, or was taken back: what is published is not in its row;
 *   · nothing is planned on the day any more (removed, or only words): the app's own line about a leftover speaks of that;
 *   · what is there is none of the day's workouts by its key, and is not one of them by its steps;
 *   · a session a coach moved to this day for the runner; an iPhone's workout; a row that does not hold what was sent;
 *   · a day that is over or was run, another plan than the runner's own week, and anything that could not be read.
 */
export const OLDER_VERSION_KEY = 'native_watch_older_version' as const;

type Db = ReturnType<typeof createServerClient>;
type Profile = Parameters<typeof convertToGarminWorkout>[1];
interface PlanRow { id: string; status?: string | null; athlete_id?: string | null; parsed_workouts?: unknown }
/** `pack`: on a workout of the club's week, the pack whose copy it is, when the runner is in it. */
interface Dated { date: string; workout: ParsedWorkout; pack?: PaceGroupKey | null }
interface Runner { id: string; group_id?: string | null; groups?: { pace_profile?: unknown } | null }
export interface SentRow {
  athlete_id: string; plan_id: string | null; workout_key: string | null; workout_date: string; workout_data: unknown; created_at: string;
  provider?: string | null; superseded_at?: string | null; device_confirmed_at?: string | null;
}
/** By date. A date that is not here is not known. */
export type OlderByDate = Map<string, boolean>;
/** The same before two sources of one day are joined: null = something of this day is not known. */
type Judged = Map<string, boolean | null>;

const COLUMNS = 'athlete_id, plan_id, workout_key, workout_date, workout_data, created_at, provider, superseded_at, device_confirmed_at';
const dateOf = (r: SentRow) => String(r.workout_date).slice(0, 10);
const segments = (v: unknown) => (v as { workoutSegments?: unknown } | null | undefined)?.workoutSegments;
const sameSteps = (now: unknown, sent: unknown) => JSON.stringify(stable(segments(now))) === JSON.stringify(stable(segments(sent)));

/** `pack`: the runner's, when only their own pack's paces are to count (./own-pack). Without it, the text of all three. */
function isSame(w: ParsedWorkout, profile: Profile, sent: unknown, pack?: PaceGroupKey | null): boolean {
  const same = (of: (text?: EarlierWords) => ParsedWorkout) =>
    [false, true].some((paceTarget) => isWhatWasSent((text) => convertToGarminWorkout(of(text), profile, { paceTarget, text }), sent, sameSteps));
  return same(() => w) || (!!pack && same((text) => withSentPacks(w, sent, pack, profile, text)));
}

/** Of a workout that was sent twice, the last one is what is there. */
function lastSent(rows: SentRow[]): SentRow[] {
  const last = new Map<string, SentRow>();
  for (const r of rows) {
    if (r.superseded_at) continue;
    const had = last.get(r.workout_key ?? '');
    if (!had || r.created_at > had.created_at) last.set(r.workout_key ?? '', r);
  }
  return [...last.values()];
}

/** `ownPack`: another pack's pace that was edited is no edit for this runner. */
const judgeOn = (r: SentRow, planned: Dated[], profile: Profile, ownPack = false) =>
  judge(r, planned.filter((p) => p.date === dateOf(r) && hasSteps(p.workout)), profile, ownPack);

function judged(rows: SentRow[], planned: Dated[], profile: Profile): Judged {
  const out: Judged = new Map();
  for (const r of lastSent(rows)) {
    const date = dateOf(r);
    const one = judgeOn(r, planned, profile);
    out.set(date, out.has(date) ? both(out.get(date)!, one) : one);
  }
  return out;
}

/** A day is older when anything on it is, and up to date only when all of it is known to be. */
const both = (a: boolean | null, b: boolean | null) => (a || b ? true : a === null || b === null ? null : false);

function join(parts: Judged[]): OlderByDate {
  const all: Judged = new Map();
  for (const part of parts) for (const [date, v] of part) all.set(date, all.has(date) ? both(all.get(date)!, v) : v);
  return new Map([...all].filter((x): x is [string, boolean] => x[1] !== null));
}

/** Pure: one runner's rows of one plan, against `planned` = the workouts they would be sent now, each with its date. */
export const olderByDate = (rows: SentRow[], planned: Dated[], profile: Profile): OlderByDate => join([judged(rows, planned, profile)]);

function judge(r: SentRow, today: Dated[], profile: Profile, ownPack: boolean): boolean | null {
  if (r.provider === 'apple' || r.device_confirmed_at || movedFrom(r) || !Array.isArray(segments(r.workout_data))) return null;
  // By its steps first: a second workout on the day gives the first one another key.
  if (today.some((p) => isSame(p.workout, profile, r.workout_data, ownPack ? p.pack : null))) return false;
  return r.workout_key && today.some((p) => p.workout.workoutKey === r.workout_key) ? true : null;
}

/** The key that what was sent has in the week now: its own if that is still the same workout, else the one it is the same as. */
function sentAsNow(r: SentRow, planned: Dated[], profile: Profile): string | undefined {
  const same = planned.filter((p) => p.date === dateOf(r) && hasSteps(p.workout) && isSame(p.workout, profile, r.workout_data, p.pack)).map((p) => p.workout.workoutKey);
  return same.find((k) => k === r.workout_key) ?? same[0];
}

/** What a runner of this plan would be sent now, each with its date. null = the row does not hold what is published. */
async function plannedOf(db: Db, plan: PlanRow, weekStart: string): Promise<((a: Runner) => Dated[]) | null> {
  if (!(PLAN_STATUSES as readonly string[]).includes(plan.status ?? '') && !isManualPlan(plan)) return null;
  const flat = (plan.parsed_workouts as { workouts?: ParsedWorkout[] } | null)?.workouts;
  // As it is written: a personal week, and what the plan builder's own publish sends of the club's (./changes `asBuilt`).
  const written = Array.isArray(flat) ? normalizeWorkoutParts({ workouts: flat }).workouts as ParsedWorkout[] : [];
  const dated = (list: ParsedWorkout[]) => list.map((workout) => ({ date: planDayKey(weekStart, workout.dayOfWeek), workout }));
  if (plan.athlete_id && written.length) {
    // In one staff wrote by hand the club's days are sent as the runner's pack has them (./own-week).
    const byHand = clubDaysByPack(plan.parsed_workouts), named = new Set((plan.parsed_workouts as { personalDays?: unknown[] }).personalDays);
    const packOf = byHand && await packKeyReader(db);
    const theirs = (a: Runner) => (byHand && packOf ? [...packWeekForWatch(byHand, packOf(a.group_id)), ...written.filter((w) => named.has(w.dayOfWeek))] : written);
    return (a) => (a.id === plan.athlete_id ? dated(theirs(a)) : []);
  }
  const copies = packCopies(plan.parsed_workouts);
  if (!copies) return null;
  const { keyOf, clubPackOf } = await packReaders(db);
  // `written` has pack 1's pace as its own, whoever gets it, so it is in no pack.
  return (a) => [...dated(packWeekForWatch(copies, keyOf(a.group_id))).map((d) => ({ ...d, pack: clubPackOf(a.group_id) })), ...dated(written)];
}

const profileOf = (a: Runner) => (a.groups?.pace_profile || {}) as Profile;

/** One runner's own week (GET /api/my-watch). Never throws: nothing is said then. */
export async function ownOlder(db: Db, own: { athlete: unknown; plan: PlanRow | null | undefined; weekStartDate: string }): Promise<OlderByDate> {
  const none: OlderByDate = new Map();
  const me = own.athlete as Runner | null;
  if (!me) return none;
  try {
    if (!(await isFeatureEnabled(OLDER_VERSION_KEY, me.id, db))) return none;
    const { data, error } = await db.from('workout_deliveries').select(COLUMNS).eq('athlete_id', me.id).eq('status', 'success')
      .gte('workout_date', maxOf(own.weekStartDate, firstOpenDay())).lte('workout_date', planDayKey(own.weekStartDate, 6));
    if (error) throw error;
    const rows = (data || []) as unknown as SentRow[];
    const ofPlan = own.plan ? rows.filter((r) => r.plan_id === own.plan!.id) : [];
    const parts: Judged[] = await Promise.all([
      ofPlan.length ? plannedOf(db, own.plan!, own.weekStartDate).then((week) => (week ? judged(ofPlan, week(me), profileOf(me)) : unknown(ofPlan))) : new Map(),
      ...rows.filter((r) => !r.plan_id && r.workout_key === `day:${dateOf(r)}`).map((r) => ofDaySession(db, r, me)),
    ]);
    return join(parts);
  } catch (err) {
    console.error('[watch/older-version] not read:', errorCode(err));
    return none;
  }
}

/** A one-day session is published over itself; one saved as a draft since does not hold what was published. */
async function ofDaySession(db: Db, row: SentRow, me: Runner): Promise<Judged> {
  const date = dateOf(row);
  const { session } = await readDaySession(date);
  if (!session?.publishedAt) return unknown([row]);
  const list = daySessionWorkouts(session, date, (await packKeyReader(db))(me.group_id));
  return judged([row], list.map((workout) => ({ date, workout })), profileOf(me));
}

/**
 * What of the CLUB's week went out in an earlier version, for the academy's "on the watch" (lib/academy/day-cards.ts watchDates):
 * `<date>|<workout key>` of each such workout, and the bare `<date>` too when it is the day's main one, which is what the day's mark
 * speaks of. A second workout that was edited takes no mark from the first. On a day whose two workouts are told apart, also what was sent
 * under a key that the workout no longer has (`nowKeyMark`). Another pack's pace that was edited makes nothing older here: only
 * the runner's own pack's counts (./own-pack). Someone in no pack is compared by the whole text. A trainee's own week is compared there. Behind no switch,
 * for that rule has none. What is not known is not here, and reads as it did. Nothing is read when nothing of the club's was sent from `today` on. Never throws.
 */
export async function clubOlderSent(db: Db, q: ClubSent & { today: string }): Promise<Set<string>> {
  return (await clubOlderSentOf(db, [q], q)).get(q.athleteId) ?? new Set();
}

export interface ClubSent {
  athleteId: string; planRows: Array<{ id?: string | null; week_start_date: string; athlete_id?: string | null; status?: string | null; parsed_workouts?: unknown }>;
  deliveries: Array<{ workout_date: string; status: string; plan_id?: string | null }>;
}
/** So many people to a read: their ids are in its address. */
const PEOPLE = 100;

/**
 * `clubOlderSent` for many at once, by athlete (the morning reminder: everyone due): the runners and what they were sent are read
 * together, never one by one. `dates`: only these are asked. Someone whose part could not be read is not here. Never throws.
 */
export async function clubOlderSentOf(db: Db, people: ClubSent[], q: { today: string; dates?: string[] }): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  try {
    const asked = (d: { workout_date: string }) => { const date = String(d.workout_date).slice(0, 10); return date >= q.today && (!q.dates || q.dates.includes(date)); };
    const plans = new Map<string, { weekStart: string; plan: PlanRow }>();
    const of = new Map<string, string[]>();
    for (const { athleteId, planRows, deliveries } of people) {
      const rows = (planRows as Array<PlanRow & { week_start_date: string }>).filter((r) => !isManualPlan(r));
      for (const weekStart of new Set(rows.map((r) => String(r.week_start_date).slice(0, 10)))) {
        const plan = pickPlan(rows.filter((r) => String(r.week_start_date).slice(0, 10) === weekStart), athleteId);
        if (!plan || plan.athlete_id || !deliveries.some((d) => d.status === 'success' && d.plan_id === plan.id && asked(d))) continue;
        plans.set(plan.id, { weekStart, plan });
        of.set(athleteId, [...(of.get(athleteId) ?? []), plan.id]);
      }
    }
    if (!of.size) return out;
    // One plan is the same for all of them, so it is built once.
    const weeks = new Map(await Promise.all([...plans].map(async ([id, p]) => [id, await plannedOf(db, p.plan, p.weekStart)] as const)));
    const ids = [...of.keys()];
    for (let i = 0; i < ids.length; i += PEOPLE) {
      const part = ids.slice(i, i + PEOPLE);
      try {
        const [who, sent] = await Promise.all([
          db.from('athletes').select('id, group_id, groups!group_id(pace_profile)').in('id', part),
          fetchAllRows<SentRow>((from, to) => {
            const rows = db.from('workout_deliveries').select(`id, ${COLUMNS}`).in('athlete_id', part).eq('status', 'success').in('plan_id', [...plans.keys()]).gte('workout_date', q.today);
            return (q.dates ? rows.in('workout_date', q.dates) : rows).order('id').range(from, to) as never;
          }),
        ]);
        if (who.error) throw who.error;
        for (const runner of (who.data || []) as unknown as Runner[]) {
          const older = new Set<string>();
          for (const planId of of.get(runner.id) ?? []) {
            const planned = weeks.get(planId)?.(runner);
            if (!planned) continue;
            for (const r of lastSent(sent.filter((x) => x.athlete_id === runner.id && x.plan_id === planId))) {
              const date = dateOf(r), judgedOlder = judgeOn(r, planned, profileOf(runner), true);
              if (judgedOlder === false && tellsClubWorkoutsApart(date)) {
                const now = sentAsNow(r, planned, profileOf(runner));
                if (now && now !== r.workout_key) older.add(nowKeyMark(date, r.workout_key, now));
              }
              if (judgedOlder !== true) continue;
              older.add(`${date}|${r.workout_key}`);
              if (mainWorkoutOf(planned.filter((p) => p.date === date).map((p) => p.workout))?.workoutKey === r.workout_key) older.add(date);
            }
          }
          out.set(runner.id, older);
        }
      } catch (err) {
        console.error('[watch/older-version] what was sent of the club\'s week was not read:', errorCode(err));
      }
    }
  } catch (err) {
    console.error('[watch/older-version] the club\'s week was not read:', errorCode(err));
  }
  return out;
}

const maxOf = (a: string, b: string) => (a > b ? a : b);
const unknown = (rows: SentRow[]): Judged => new Map(rows.map((r) => [dateOf(r), null]));

/** The days of GET /api/my-watch with what is known of each. With nothing known they come back as they are. */
export function withOlder<D extends { ran: boolean }>(days: Record<string, D>, older: OlderByDate): Record<string, D & { olderVersion?: boolean }> {
  if (!older.size) return days;
  return Object.fromEntries(Object.entries(days).map(([date, d]) => [date, d.ran || !older.has(date) ? d : { ...d, olderVersion: older.get(date)! }]));
}

/**
 * The staff's tracking of a week with `olderDays` (0 = Sunday) on each runner of whom it is known: the days that read "ok" and
 * hold an earlier version. [] = each of their coming days is up to date. `who` is the reader: the switch is theirs. Never throws.
 */
export async function withOlderDays(status: PlanWatchStatus, planId: string, weekStart: string, who: string | null | undefined): Promise<PlanWatchStatus> {
  try {
    if (!who) return status;
    const db = createServerClient();
    if (!(await isFeatureEnabled(OLDER_VERSION_KEY, who, db))) return status;
    const from = maxOf(weekStart, firstOpenDay());
    const open = [0, 1, 2, 3, 4, 5, 6].filter((d) => planDayKey(weekStart, d) >= from);
    const ids = status.runners.filter((r) => open.some((d) => r.days[d] === 'ok')).map((r) => r.athleteId);
    if (!ids.length) return status;
    const [{ data: plan, error }, people, rows] = await Promise.all([
      db.from('weekly_plans').select('id, status, athlete_id, parsed_workouts').eq('id', planId).eq('week_start_date', weekStart).maybeSingle(),
      db.from('athletes').select('id, group_id, groups!group_id(pace_profile)').in('id', ids),
      fetchAllRows<SentRow>((a, b) => db.from('workout_deliveries').select(`id, ${COLUMNS}`).eq('plan_id', planId).eq('status', 'success')
        .gte('workout_date', from).order('id').range(a, b) as never),
    ]);
    if (error || people.error) throw error ?? people.error;
    const week = plan ? await plannedOf(db, plan as PlanRow, weekStart) : null;
    if (!week) return status;
    const said = new Map(((people.data || []) as unknown as Runner[]).map((a) => [a.id, olderByDate(rows.filter((r) => r.athlete_id === a.id), week(a), profileOf(a))]));
    return {
      ...status,
      runners: status.runners.map((r) => {
        const mine = said.get(r.athleteId);
        const ok = open.filter((d) => r.days[d] === 'ok');
        const olderDays = ok.filter((d) => mine?.get(planDayKey(weekStart, d)) === true);
        const known = ok.length > 0 && ok.every((d) => mine?.has(planDayKey(weekStart, d)));
        return olderDays.length || known ? { ...r, olderDays } : r;
      }),
    };
  } catch (err) {
    console.error('[watch/older-version] a week was not read:', errorCode(err));
    return status;
  }
}
