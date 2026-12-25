import { createServerClient } from '@/lib/supabase/server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import type { ParsedWorkout } from '@/lib/ai/types';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import { packCopies, packWeekForWatch } from '@/lib/plans/pack-copies';
import { packKeyReader } from '@/lib/plans/pack-key';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { WATCH_TEXT, isWhatWasSent } from '@/lib/garmin/watch-text';
import { personalDeliveryDays } from '@/lib/garmin/push-week';
import { hasSteps } from '@/lib/plans/workout-parsing';
import { personalDates } from '@/lib/plans/personal-week';
import { clubWeekGetters } from '@/lib/week-setup/watch-batches';
import { readSetting } from '@/lib/week-setup/server';
import { WATCH_RESULTS_KEY, choseNot, type WatchResultsStore } from '@/lib/week-setup/watch-results';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { readDaySession } from '@/lib/day-session/server';
import { withDayNote } from '@/lib/day-session/workout';

// ═════════════════════════════════════════════════════════════════════════════
// "לעדכן בשעונים" (mockup watch-update; Ofer, 10-20)
//
// After an edit, what on the watches is now the old version, and whose. Every send
// keeps exactly what it put on each runner's watch (workout_deliveries.workout_data,
// the Garmin workout as sent), so the answer is a comparison: rebuild what would be
// sent to THAT runner now (their own pack's copy, the same steps the senders take)
// and set it beside what was sent. Only future days, only what really differs, and
// only the runners who hold it: the update then re-sends exactly that through the
// existing senders, which delete the old copy off the watch first.
//
// A workout added after the send left nothing on any watch to compare with, so it was never
// told. Whoever has something of this week and not that workout is not up to date either
// (`withoutIt` below says who that is not true of).
// ═════════════════════════════════════════════════════════════════════════════

type Db = ReturnType<typeof createServerClient>;
type StoredPaceProfile = Parameters<typeof convertToGarminWorkout>[1];

/** Fields Garmin or the sender fill in that say nothing about the workout itself. */
const VOLATILE = new Set(['workoutId', 'ownerId', 'createdDate', 'updatedDate', 'author', 'uploadTimestamp', 'shared', 'consumer', 'atpPlanId', 'workoutProvider', 'workoutSourceId', 'garminAccountRef', 'garminAccountLeft', WATCH_TEXT]);

export function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      if (VOLATILE.has(k)) continue;
      const x = (v as Record<string, unknown>)[k];
      if (x === null || x === undefined) continue;
      // The watch text's spacing and dash style are the converter's, not the coach's:
      // "4:50 – 5:30" and "4:50–5:30" are the same session.
      out[k] = typeof x === 'string' && k === 'description' ? x.replace(/\s*[–—-]\s*/g, '-').replace(/\s+/g, ' ').trim() : stable(x);
    }
    return out;
  }
  return v;
}

/** Pure: is what would go now the same as what went? */
export function sameOnWatch(now: unknown, sent: unknown): boolean {
  return JSON.stringify(stable(now)) === JSON.stringify(stable(sent));
}

/** `w` as it would go now is what this row holds. The converter's own new words are no edit (lib/garmin/watch-text). */
const holds = (w: ParsedWorkout, profile: StoredPaceProfile, sent: unknown, note: boolean) =>
  isWhatWasSent((text) => convertToGarminWorkout(w, profile, { paceTarget: false, text, note }), sent, sameOnWatch);

export interface WatchChangeDay {
  key: string;
  dayOfWeek: number;
  date: string;
  /** Runners whose watch holds the previous version of this day, or the week without this workout. */
  stale: string[];
}
export interface WatchChanges { days: WatchChangeDay[]; staleAthletes: string[] }

interface Row { athlete_id: string; workout_key: string | null; workout_date: string; workout_data: unknown; created_at: string }
interface Athlete { id: string; group_id: string | null; groups: { pace_profile?: unknown } | null }

/**
 * The newest successful delivery per runner and key, and those runners. Throws when either was not read (R119-05):
 * "nobody holds an old version" is an answer the coach acts on.
 */
async function lastDelivered(db: Db, filter: { planId?: string; key?: string }, fromDate: string) {
  // Paged: `.limit(2000)` was cut at 1000, and a runner whose delivery fell outside it was
  // never reported as holding the old version.
  const data = await fetchAllRows<Row>((from, to) => {
    const q = db.from('workout_deliveries').select('athlete_id, workout_key, workout_date, workout_data, created_at')
      .eq('status', 'success').gte('workout_date', fromDate);
    return (filter.planId ? q.eq('plan_id', filter.planId) : q.is('plan_id', null).eq('workout_key', filter.key!))
      .order('created_at', { ascending: false }).order('id').range(from, to);
  });
  const latest = new Map<string, Row>();
  for (const r of data) {
    const k = `${r.athlete_id}|${r.workout_key}`;
    if (!latest.has(k)) latest.set(k, r);
  }
  const ids = [...new Set([...latest.values()].map((r) => r.athlete_id))];
  const { data: people, error } = ids.length
    ? await db.from('athletes').select('id, group_id, groups!group_id(pace_profile)').in('id', ids)
    : { data: [] as Athlete[], error: null };
  if (error) throw error;
  return { latest, people: (people || []) as unknown as Athlete[] };
}

function compare(
  latest: Map<string, Row>, people: Athlete[],
  workoutsFor: (a: Athlete) => ParsedWorkout[], dateOf: (w: ParsedWorkout) => string,
  /** The same session as another sender writes it: a watch holding this one is up to date too. */
  alsoCurrent: Map<string, ParsedWorkout> = new Map(),
  /** The club week: a workout nothing was delivered for goes here, and one delivered for a day before `from` is behind them. */
  week?: { from: string; absent: Absent[] },
): WatchChanges {
  const byKey = new Map<string, WatchChangeDay>();
  for (const a of people) {
    const profile = (a.groups?.pace_profile || {}) as StoredPaceProfile;
    const workouts = workoutsFor(a);
    // As the sender does: the note goes with a one-day session, not with the club week.
    const note = !week;
    for (const w of workouts) {
      const key = w.workoutKey;
      if (!key) continue;
      const row = latest.get(`${a.id}|${key}`);
      if (!row) week?.absent.push({ athlete: a, workout: w, key, date: dateOf(w), keys: new Set(workouts.map((x) => x.workoutKey)) });
      if (!row || isQueued(row) || (week && row.workout_date < week.from)) continue;
      if (holds(w, profile, row.workout_data, note)) continue;
      const other = alsoCurrent.get(key);
      if (other && holds(other, profile, row.workout_data, note)) continue;
      tell(byKey, key, w.dayOfWeek, dateOf(w), a.id);
    }
  }
  return answerOf([...byKey.values()]);
}

function tell(byKey: Map<string, WatchChangeDay>, key: string, dayOfWeek: number, date: string, athleteId: string) {
  const day = byKey.get(key) ?? { key, dayOfWeek, date, stale: [] };
  day.stale.push(athleteId);
  byKey.set(key, day);
}

function answerOf(all: WatchChangeDay[]): WatchChanges {
  const days = [...all].sort((x, y) => x.date.localeCompare(y.date));
  return { days, staleAthletes: [...new Set(days.flatMap((d) => d.stale))] };
}

const isQueued = (r: { workout_data: unknown }) => !!(r.workout_data as { queued?: boolean } | null)?.queued;

/** A workout of this runner's week that no delivery is recorded for. `keys`: all of their week's. */
interface Absent { athlete: Athlete; workout: ParsedWorkout; key: string; date: string; keys: Set<string | undefined> }

/** A delivery not confirmed yet is still on its way for this long. */
const ON_ITS_WAY_MS = 10 * 60_000;

/**
 * Of those, the ones a send would put on that runner's watch and that are not there. Not: whoever a club week is not sent
 * to, a session they were sent the week without, a day that is their own coach's or a race's, one on its way, and
 * a week of which they were only ever sent some days. Throws when any of it was not read, like the rest.
 */
async function withoutIt(db: Db, absent: Absent[], latest: Map<string, Row>, week: { planId: string; start: string; today: string }): Promise<Absent[]> {
  let left = absent.filter((x) => x.date >= week.today && hasSteps(x.workout));
  if (!left.length) return [];
  // A second workout on a day gives the first one another key (day-2-part-1-single becomes -main): the same workout is still there.
  const old = new Map<string, Row[]>();
  for (const r of latest.values()) old.set(r.athlete_id, [...(old.get(r.athlete_id) ?? []), r]);
  // A session of this day was moved to another one for this runner: with a second workout on the day, it is not known which
  // of them they have, and the day sent again would give it to them twice.
  left = left.filter((x) => !(old.get(x.athlete.id) ?? []).some((r) => r.workout_key?.startsWith(`day-${x.workout.dayOfWeek}-`) && r.workout_date !== x.date));
  left = left.filter((x) => {
    const rows = old.get(x.athlete.id) ?? [];
    const profile = (x.athlete.groups?.pace_profile || {}) as StoredPaceProfile;
    const i = rows.findIndex((r) => r.workout_date === x.date && !x.keys.has(r.workout_key ?? undefined) && holds(x.workout, profile, r.workout_data, false));
    // One delivery is one workout: of two alike, the second is still missing.
    if (i >= 0) rows.splice(i, 1);
    return i < 0;
  });
  if (!left.length) return [];

  const ids = [...new Set(left.map((x) => x.athlete.id))];
  const [gets, store, pendingRead, ownRead] = await Promise.all([
    clubWeekGetters(db, ids),
    readSetting<WatchResultsStore>(db, WATCH_RESULTS_KEY, {}),
    db.from('workout_deliveries').select('athlete_id, workout_key, workout_data, created_at').eq('plan_id', week.planId).eq('status', 'pending').in('athlete_id', ids),
    db.from('weekly_plans').select('athlete_id, parsed_workouts').in('athlete_id', ids).eq('week_start_date', week.start),
  ]);
  if (pendingRead.error) throw pendingRead.error;
  if (ownRead.error) throw ownRead.error;
  const coming = new Set(((pendingRead.data || []) as Array<Omit<Row, 'workout_date'>>)
    .filter((r) => isQueued(r) || Date.now() - Date.parse(r.created_at) < ON_ITS_WAY_MS).map((r) => `${r.athlete_id}|${r.workout_key}`));
  // Their own days: those a send leaves alone, and those a race was written for and not sent yet.
  const own = new Map<string, Set<string>>();
  for (const p of (ownRead.data || []) as Array<{ athlete_id: string; parsed_workouts: unknown }>) {
    const days = own.get(p.athlete_id) ?? await personalDeliveryDays(db, p.athlete_id, week.start, { orThrow: true });
    for (const d of personalDates(p, week.start)) days.add(d);
    own.set(p.athlete_id, days);
  }
  const record = store[week.start];
  return left.filter((x) => gets.has(x.athlete.id) && !coming.has(`${x.athlete.id}|${x.key}`) && !own.get(x.athlete.id)?.has(x.date)
    && !choseNot(record, x.athlete.id, x.workout.dayOfWeek));
}

/** The club week: which of its days, from today on, are the old version on whose watch. */
export async function planWatchChanges(planId: string, db: Db = createServerClient(), from?: string): Promise<WatchChanges> {
  const { data: plan, error } = await db.from('weekly_plans').select('parsed_workouts, week_start_date, athlete_id').eq('id', planId).maybeSingle();
  if (error) throw error;
  if (!plan || plan.athlete_id) return { days: [], staleAthletes: [] };
  const copies = packCopies(plan.parsed_workouts);
  if (!copies) return { days: [], staleAthletes: [] };
  // `from`: only for checking the comparison against past sends; the screens never pass it.
  const today = from ?? israelToday();
  const weekStart = String(plan.week_start_date);
  if (addDaysToDateStr(weekStart, 6) < today) return { days: [], staleAthletes: [] };
  // From the week's first day: whoever has only days that are behind has the week too.
  const { latest, people } = await lastDelivered(db, { planId }, weekStart < today ? weekStart : today);
  if (!people.length) return { days: [], staleAthletes: [] };
  const packOf = await packKeyReader(db);
  // A week stored flat has two senders today: the plan builder's publish writes the list as it
  // is, every other sender the runner's own pack's copy. Holding either is holding this version.
  const flat = (plan.parsed_workouts as { workouts?: ParsedWorkout[] }).workouts;
  const asBuilt = new Map((Array.isArray(flat) ? normalizeWorkoutParts({ workouts: flat }).workouts : []).map((w) => [w.workoutKey as string, w]));
  const absent: Absent[] = [];
  const r = compare(latest, people, (a) => packWeekForWatch(copies, packOf(a.group_id)),
    (w) => addDaysToDateStr(weekStart, w.dayOfWeek), asBuilt, { from: today, absent });
  const byKey = new Map(r.days.filter((d) => d.date >= today).map((d) => [d.key, d]));
  for (const x of await withoutIt(db, absent, latest, { planId, start: weekStart, today })) tell(byKey, x.key, x.workout.dayOfWeek, x.date, x.athlete.id);
  return answerOf([...byKey.values()]);
}

/** A one-day session: is it the old version on whose watch. */
export async function dayWatchChanges(date: string, db: Db = createServerClient()): Promise<WatchChanges> {
  if (date < israelToday()) return { days: [], staleAthletes: [] };
  const { session: s } = await readDaySession(date);
  if (!s) return { days: [], staleAthletes: [] };
  const key = `day:${date}`;
  const { latest, people } = await lastDelivered(db, { key }, date);
  if (!people.length) return { days: [], staleAthletes: [] };
  const packOf = await packKeyReader(db);
  const dayOfWeek = new Date(`${date}T12:00:00`).getDay();
  const base = normalizeWorkoutParts({ workouts: [{ dayOfWeek, name: s.title || 'אימון', steps: s.steps }] }).workouts as ParsedWorkout[];
  const split = splitIntoGroups({ workouts: base });
  return compare(latest, people, (a) => {
    const own = split[packOf(a.group_id)]?.workouts ?? base;
    // The day's delivery rows carry the session's own key, whatever key the planner shape made.
    return withDayNote(withGroupPaces(normalizeWorkoutParts({ workouts: own }).workouts, split) as ParsedWorkout[], s).map((w) => ({ ...w, workoutKey: key }));
  }, () => date);
}
