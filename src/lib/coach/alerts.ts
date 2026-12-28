/**
 * The staff alerts column (TP-VS-MADREGOT §2 rank 6): the roster as a to-do list.
 *
 *  - `noRun`       no run in N+ days, or never — `computeQuiet`, the one source the
 *                  management screens already share (injured / paused runners are never quiet).
 *                  Not for whoever has nothing connected and logs nothing: they are in `notConnected`;
 *  - `notOnWatch`  the next session (today's while not yet run, else tomorrow's) has no
 *                  confirmed delivery to a connected Garmin (`workout_deliveries` status
 *                  'success', the read-back push-week.ts writes); runners with no Garmin are
 *                  not judged, nor whoever's plan is written outside the system (nothing is to go);
 *  - `sleepLow`    last night below the runner's own normal range ('less' / 'veryLittle');
 *  - `rhrHigh`     this morning's resting HR above it ('bitHigh' / 'high'), or the 3-morning rule.
 *
 * The body numbers are `buildBodyPayload` (lib/academy/body.ts), the trainee's own "הגוף"
 * screen, so an alert here is the verdict that screen shows. Long sleep and a low RHR are
 * good news and never an alert.
 *
 * Sleep and resting HR are health data, read under `/api/academy/body`'s rule (`mayCoach`):
 * an academy manager, an admin or the owner for everyone in scope, an academy coach for
 * their own trainees, and nobody else. A club coach gets the run and watch alerts only.
 */

import { breakDays } from '@/lib/athletes/away';
import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { buildBodyPayload } from '@/lib/academy/body';
import { RANGE_DAYS, isLearning, type WellnessNight } from '@/lib/academy/normal-range';
import { loadNoDataIds } from '@/lib/academy/no-data-server';
import { computeQuiet, type QuietRunner } from './quiet';
import { loadGradedWeeks, type GradedWeek } from './graded-weeks-server';
import { hasSteps } from '@/lib/plans/workout-parsing';
import type { Availability } from './attention';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { notPackSend } from '@/lib/watch/pack-row';
import { monitorOnlyOf } from '@/lib/watch/monitor-only';

type Db = ReturnType<typeof createServerClient>;

/**
 * T-13, 22.12: sleep and resting HR alerts are OFF for everybody, admins and the owner included. Together they are one
 * club-wide list of health data, and no approved screen draws it. While this is false the route asks for nobody's
 * health, `athlete_wellness` is not read, and the answer has no `sleepLow` / `rhrHigh`, not even a count.
 * Turning it on is the owner's decision; the readers would then be GET /api/academy/body's, as before.
 */
export const HEALTH_ALERTS_ON: boolean = false;
export const NO_RUN_DEFAULT_DAYS = 3;
export const NO_RUN_MAX_DAYS = 60;
const CHUNK = 200;

export type CoachAlert =
  | { kind: 'noRun'; lastRun: string | null; daysSince: number | null }
  | { kind: 'notOnWatch'; date: string; workout: string | null }
  | { kind: 'sleepLow'; date: string; verdict: 'less' | 'veryLittle'; sleepSec: number; lo: number }
  | { kind: 'rhrHigh'; date: string; verdict: 'bitHigh' | 'high' | null; bpm: number; hi: number; streak: boolean };

export type AlertKind = CoachAlert['kind'];

export interface AlertRunner {
  id: string;
  name: string;
  squad: number | null;
  pack: string | null;
  groupId: string | null;
  availability: Availability;
  availabilityFrom?: string;
  availabilityUntil?: string | null;
  alerts: CoachAlert[];
}

export interface AlertsPayload {
  today: string;
  noRunDays: number;
  /** Whose sleep / RHR were read: everyone in scope, the caller's own trainees, or nobody. */
  health: 'all' | 'trainees' | 'none';
  /** By kind. `sleepLow` / `rhrHigh` are there only when somebody's sleep / RHR was read (`health` not 'none'). */
  counts: Partial<Record<AlertKind, number>>;
  /** Only runners with at least one alert: most alerts first, then by name. */
  runners: AlertRunner[];
  /** Neither Garmin nor Strava, and no run logged lately: whether they ran is not known. Absent when there is nobody. */
  notConnected?: Array<{ id: string; name: string }>;
}

/** Sleep / RHR alerts off one runner's nights (pure). */
export function healthAlerts(nights: WellnessNight[], today: string): CoachAlert[] {
  const body = buildBodyPayload({ nights, today, feedback: [] });
  const out: CoachAlert[] = [];
  const s = body.sleep;
  if (s.latest && (s.verdict === 'less' || s.verdict === 'veryLittle') && !isLearning(s.range)) {
    out.push({ kind: 'sleepLow', date: s.latest.date, verdict: s.verdict, sleepSec: s.latest.value, lo: Math.round(s.range.lo) });
  }
  const r = body.rhr;
  const high = r.verdict === 'bitHigh' || r.verdict === 'high' ? r.verdict : null;
  if (r.latest && !isLearning(r.range) && (high || r.streak.flag)) {
    out.push({ kind: 'rhrHigh', date: r.latest.date, verdict: high, bpm: r.latest.value, hi: Math.round(r.range.hi), streak: r.streak.flag });
  }
  return out;
}

/** One workout of a day that has two or more. */
export interface DayWorkout {
  name: string | null;
  /** The keys of its parts. */
  keys: ReadonlySet<string>;
  optional: boolean;
  /** Run, or a run of the day may have been it: nothing is waiting for it. */
  past: boolean;
}

/** The days of a graded week that have two workouts (academy/same-day.ts), for the watch. Empty while the start day is not set. */
export function daysWithTwo(week: Pick<GradedWeek, 'apart' | 'others' | 'adh'>): Map<string, DayWorkout[]> {
  const out = new Map<string, DayWorkout[]>();
  for (const [date, workouts] of week.apart ?? []) {
    const rows = [...week.adh.workouts, ...(week.others ?? [])].filter((r) => r.date === date);
    const list = workouts.filter((parts) => parts.some(hasSteps)).flatMap((parts): DayWorkout[] => {
      const keys = new Set(parts.flatMap((w) => (w.workoutKey ? [w.workoutKey] : [])));
      const row = rows.find((r) => r.planned.workoutKey && keys.has(r.planned.workoutKey));
      if (!row) return [];
      const unsure = !!row.notJudged;
      return [{ name: row.name, keys, optional: !!row.planned.optional, past: row.completed || unsure }];
    });
    if (rows.length) out.set(date, list);
  }
  return out;
}

/**
 * Of a day's workouts, one that still waits to be run and is not on the watch. A key says the place on the day and can have
 * changed since the send: a delivery of a key the day no longer has stands for one workout too (academy/unsent-days.ts).
 */
function notDelivered(day: DayWorkout[], waiting: DayWorkout[], delivered: ReadonlySet<string | null> | undefined): DayWorkout | null {
  if (delivered?.has(null)) return null;
  const sent = [...(delivered ?? [])].filter((k): k is string => k !== null);
  // One that is optional is expected nowhere, so it is not missing and takes no other's delivery.
  const without = day.filter((w) => !w.optional && !sent.some((k) => w.keys.has(k)));
  const strays = sent.filter((k) => !day.some((w) => w.keys.has(k))).length;
  if (without.length <= strays) return null;
  return waiting.find((w) => without.includes(w)) ?? null;
}

/**
 * The next session not confirmed on the watch, or null (pure): today's while it is not yet
 * run, else tomorrow's. Optional sessions are not expected on the watch.
 * `two`: the days with two workouts, each asked for by itself, with the keys delivered on each day.
 */
export function watchAlert(
  sessions: Array<{ date: string; name: string | null; completed: boolean; optional?: boolean }>,
  onWatch: Set<string>,
  today: string,
  two?: { days: ReadonlyMap<string, DayWorkout[]>; keysOn: ReadonlyMap<string, ReadonlySet<string | null>> },
): CoachAlert | null {
  const tomorrow = addDaysToDateStr(today, 1);
  for (const date of [today, tomorrow]) {
    const day = two?.days.get(date);
    if (day) {
      const waiting = day.filter((w) => !w.optional && !(date === today && w.past));
      if (!waiting.length) continue;
      const lost = notDelivered(day, waiting, two!.keysOn.get(date));
      return lost ? { kind: 'notOnWatch', date, workout: lost.name || null } : null;
    }
    const s = sessions.find((x) => x.date === date && !x.optional);
    if (!s || (date === today && s.completed)) continue;
    return onWatch.has(date) ? null : { kind: 'notOnWatch', date, workout: s.name || null };
  }
  return null;
}

export async function computeCoachAlerts(
  db: Db,
  opts: {
    scope: Set<string> | null;
    /** Runners whose health data the caller may read: null = everyone in scope. */
    healthIds: Set<string> | null;
    health: AlertsPayload['health'];
    noRunDays: number;
    now?: Date;
    /** Given = it is told who of the scope is injured or on a break and without a run as long (./no-run-handled). They are not in the answer. */
    onAway?: (away: QuietRunner[]) => void;
  },
): Promise<AlertsPayload> {
  const today = israelToday(opts.now);
  const tomorrow = addDaysToDateStr(today, 1);
  const weeks = [...new Set([planWeekStartOf(today), planWeekStartOf(tomorrow)])];
  const counts: Partial<Record<AlertKind, number>> = { noRun: 0, notOnWatch: 0, ...(opts.health === 'none' ? {} : { sleepLow: 0, rhrHigh: 0 }) };

  const [runners, quiet] = await Promise.all([
    // Published weeks only: a draft was never sent, so it is not "missing from the watch".
    loadGradedWeeks(db, { weeks, runsTo: today, scope: opts.scope, statuses: PLAN_STATUSES }),
    computeQuiet(db, { days: opts.noRunDays, now: opts.now, ...(opts.onAway ? { away: true } : {}) }),
  ]);
  const empty: AlertsPayload = { today, noRunDays: opts.noRunDays, health: opts.health, counts, runners: [] };
  if (!runners.length) return empty;
  const ids = runners.map((r) => r.id);
  opts.onAway?.((quiet.away ?? []).filter((q) => ids.includes(q.id)));
  const active = runners.filter((r) => r.availability === 'active').map((r) => r.id);
  const healthIds = opts.health === 'none' ? [] : ids.filter((id) => !opts.healthIds || opts.healthIds.has(id));

  const quietIds = new Set(quiet.quiet.map((q) => q.id));
  const noDataP = loadNoDataIds(db, active.filter((id) => quietIds.has(id)), today);
  const [garmin, deliveries, nights] = await Promise.all([
    garminConnected(db, active),
    active.length ? fetchAllRows<{ id: string; athlete_id: string; workout_date: string; status: string; workout_key: string | null }>((a, b) => db
      .from('workout_deliveries')
      .select('id, athlete_id, workout_date, status, workout_key')
      .in('athlete_id', active)
      .in('workout_date', [today, tomorrow])
      .eq('status', 'success')
      .order('id')
      .range(a, b)).catch(() => null) : Promise.resolve([]),
    healthIds.length ? fetchAllRows<{ athlete_id: string; date: string; sleep_seconds: number | null; resting_hr: number | null }>((a, b) => db
      .from('athlete_wellness')
      .select('athlete_id, date, sleep_seconds, resting_hr')
      .in('athlete_id', healthIds)
      .gte('date', addDaysToDateStr(today, -(RANGE_DAYS + 1)))
      .lte('date', today)
      .order('athlete_id')
      .order('date')
      .range(a, b)).catch(() => []) : Promise.resolve([]),
  ]);

  const quietById = new Map(quiet.quiet.map((q) => [q.id, q]));
  const onWatchBy = new Map<string, Set<string>>();
  const keysBy = new Map<string, Map<string, Set<string | null>>>();
  for (const d of (deliveries || []).filter(notPackSend)) {
    const set = onWatchBy.get(d.athlete_id) || new Set<string>();
    set.add(String(d.workout_date).slice(0, 10));
    onWatchBy.set(d.athlete_id, set);
    const day = String(d.workout_date).slice(0, 10);
    const keys = keysBy.get(d.athlete_id) ?? new Map<string, Set<string | null>>();
    keysBy.set(d.athlete_id, keys.set(day, (keys.get(day) ?? new Set<string | null>()).add(d.workout_key ?? null)));
  }
  const nightsBy = new Map<string, WellnessNight[]>();
  for (const n of nights) {
    nightsBy.set(n.athlete_id, [...(nightsBy.get(n.athlete_id) || []), {
      date: String(n.date).slice(0, 10), sleep_seconds: n.sleep_seconds ?? null, resting_hr: n.resting_hr ?? null,
    }]);
  }

  const noData = await noDataP;
  // Not read: as without the marks.
  const watchless = garmin.size ? await monitorOnlyOf(db, [...garmin]).catch(() => new Set<string>()) : new Set<string>();
  const out: AlertRunner[] = [];
  for (const r of runners) {
    const alerts: CoachAlert[] = [];
    const q = quietById.get(r.id);
    if (q && r.availability === 'active' && !noData.has(r.id)) alerts.push({ kind: 'noRun', lastRun: q.lastRun, daysSince: q.daysSince });
    // A failed delivery read judges nobody: "not on the watch" must be a fact, not a read error.
    if (deliveries && r.availability === 'active' && garmin.has(r.id) && !watchless.has(r.id)) {
      const sessions = r.weeks.flatMap((g) => g.adh.workouts.filter((w) => !w.planned.restRow).map((w) => ({ date: w.date, name: w.name, completed: w.completed || !!w.notJudged, optional: w.planned.optional })));
      const two = new Map(r.weeks.flatMap((g) => [...daysWithTwo(g)]));
      const w = watchAlert(sessions, onWatchBy.get(r.id) || new Set(), today, { days: two, keysOn: keysBy.get(r.id) ?? new Map() });
      if (w) alerts.push(w);
    }
    if (healthIds.includes(r.id)) alerts.push(...healthAlerts(nightsBy.get(r.id) || [], today));
    if (!alerts.length) continue;
    for (const a of alerts) counts[a.kind] = (counts[a.kind] ?? 0) + 1;
    out.push({ id: r.id, name: r.name, squad: r.squad, pack: r.pack, groupId: r.groupId, availability: r.availability, ...breakDays(r.break), alerts });
  }
  out.sort((a, b) => b.alerts.length - a.alerts.length || a.name.localeCompare(b.name, 'he'));
  const notConnected = runners.filter((r) => noData.has(r.id)).map((r) => ({ id: r.id, name: r.name }));
  return { ...empty, counts, runners: out, ...(notConnected.length ? { notConnected } : {}) };
}

/**
 * Which of these runners have a Garmin connection. Only ids come back: the credential
 * column is filtered on, never selected. A failed read is "none" (no watch alerts).
 */
async function garminConnected(db: Db, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await db.from('athletes').select('id').in('id', ids.slice(i, i + CHUNK)).not('garmin_auth', 'is', null);
    if (error) return new Set();
    for (const r of (data || []) as Array<{ id: string }>) out.add(r.id);
  }
  return out;
}
