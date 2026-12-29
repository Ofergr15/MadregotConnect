// ── Pack-leader status (T123, Roi 12.12 item 8) ─────────────────────────────
//
// One screen for a pack leader: this week's pack plan day by day, and per member whether
// they did each day's workout and whether they wrote to the coach and still wait.
//
// What a leader may see is deliberately coarse: a per-day STATUS (done / partial / missed /
// pending / upcoming / rest), never a score, a pace, a verdict or HR. It is the rule of the
// runner's own week in the app (plans/day-outcome), so a leader and the runner read a day the
// same way: only the runs the day asks for count, each against its own run. Plan week is Sunday; a run's day is its own local date
// (activityLocalDateStr), compared as dates.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ActualActivity } from '@/lib/academy/adherence';
import { packWorkouts } from '@/lib/groups/pack-lane';
import { isDayDone, requiredRuns, type AskedSession } from '@/lib/plans/day-outcome';
import { bothNames } from '@/lib/plans/day-names';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { buildWeekSessions, dedupeWorkoutsByDay, planDayKey } from '@/lib/plans/workout-parsing';
import { isRunActivityType } from '@/lib/prs/pr-buckets';
import { isFeatureEnabled } from '@/lib/features/server';
import { isManualPlan } from '@/lib/plans/scope-server';
import { EASY_SWITCH, onEasyWeek } from '@/lib/watch/easy-hold';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { activityLocalDateStr, addDaysToDateStr, planWeekStartOf } from '@/lib/utils';
import type { ParsedWorkout } from '@/lib/ai/types';
import type { PackMember } from './server';

export const LEADER_STATUS_FEATURE = 'pack_leader_status' as const;

export type DayStatus = 'done' | 'partial' | 'missed' | 'pending' | 'upcoming' | 'rest';

/** `hasWorkout`: the day asks for a run. An optional one, strength and a rest row do not. */
export interface PlanDay { date: string; dayOfWeek: number; title: string | null; hasWorkout: boolean }
export interface MemberStatus {
  athleteId: string;
  name: string;
  avatarUrl: string | null;
  days: Array<{ date: string; status: DayStatus }>;
  doneCount: number;
  dueCount: number;
  /** Why there are no marks (`days` empty, both counts 0). Null = the member is marked against the pack's plan. */
  noMarks: 'academy_trainee' | 'own_week' | null;
  /** Wrote to the coach and still waits for an answer (T120). Null = unknown (not a trainee / Stream down). */
  waitingForCoach: { since: string; waitingHours: number } | null;
}

/** One member, one plan day. `runs` are that member's runs dated that day. */
export function dayStatus(asked: AskedSession[] | null, date: string, today: string, runs: ActualActivity[]): DayStatus {
  if (!asked) return 'rest';
  if (date > today) return 'upcoming';
  if (!runs.some((r) => r.distance > 0)) return date === today ? 'pending' : 'missed';
  return isDayDone(asked, runs.map((r) => r.distance / 1000)) ? 'done' : 'partial';
}

/** The week's seven days. Priced over the whole week, as the runner's own is (an unpaced run takes the week's easy pace). */
export function planDays(weekStart: string, workouts: ParsedWorkout[]): Array<PlanDay & { asked: AskedSession[] | null }> {
  const sessions = buildWeekSessions(dedupeWorkoutsByDay(workouts));
  return Array.from({ length: 7 }, (_, dow) => {
    const w = workouts.find((x) => x.dayOfWeek === dow) ?? null;
    const day = sessions.filter((s) => s.dayOfWeek === dow);
    const asked = requiredRuns(day).length ? day : null;
    const date = planDayKey(weekStart, dow);
    const both = bothNames(workouts.filter((x) => x.dayOfWeek === dow), date);
    return { date, dayOfWeek: dow, title: both ?? (w ? (w.workoutName || w.name || null) : null), hasWorkout: !!asked, asked };
  });
}

/**
 * Who of these is an academy trainee: their coach writes their week, so the pack's plan says nothing about them.
 * Only that they are one: whether they have a week, and what is in it, is not the leader's. A failed read throws,
 * or a trainee would be marked by the pack's plan.
 */
export async function traineeIds(db: SupabaseClient, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const { data, error } = await db.from('athletes').select('id, is_academy').in('id', ids);
  if (error) throw new Error(error.message);
  return new Set(((data || []) as Array<{ id: string; is_academy: boolean | null }>).filter((a) => a.is_academy).map((a) => a.id));
}

/**
 * Who of these has a week of their own that staff wrote: the pack's plan is not theirs to be marked by. An easy week (lib/watch/easy-hold.ts), and
 * for whoever has `easy_week_club` a race week too, in the same words: so the words say nothing about the reason. A failed read throws.
 */
export async function ownWeekIds(db: SupabaseClient, ids: string[], weekStart: string): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const out = await onEasyWeek(db as never, ids, addDaysToDateStr(weekStart, 6));
  const { data, error } = await db.from('weekly_plans').select('athlete_id, parsed_workouts').in('athlete_id', ids).eq('week_start_date', weekStart);
  if (error) throw new Error(error.message);
  for (const r of (data || []) as Array<{ athlete_id: string; parsed_workouts: unknown }>) {
    if (out.has(r.athlete_id) || !isManualPlan(r)) continue;
    // One that ended in the middle of this week is still not the pack's whole week.
    if ((r.parsed_workouts as { easyWeek?: unknown }).easyWeek || await isFeatureEnabled(EASY_SWITCH, r.athlete_id, db)) out.add(r.athlete_id);
  }
  return out;
}

export function buildMemberStatus(
  members: PackMember[],
  days: Array<PlanDay & { asked: AskedSession[] | null }>,
  runsByAthlete: Map<string, ActualActivity[]>,
  waiting: Map<string, { since: string; waitingHours: number }>,
  today: string,
  trainees: ReadonlySet<string> = new Set(),
  ownWeek: ReadonlySet<string> = new Set(),
): MemberStatus[] {
  return members.map((m) => {
    const who = { athleteId: m.athleteId, name: m.name, avatarUrl: m.avatarUrl };
    const waitingForCoach = waiting.get(m.athleteId) ?? null;
    if (trainees.has(m.athleteId)) return { ...who, days: [], doneCount: 0, dueCount: 0, noMarks: 'academy_trainee', waitingForCoach };
    if (ownWeek.has(m.athleteId)) return { ...who, days: [], doneCount: 0, dueCount: 0, noMarks: 'own_week', waitingForCoach };
    const runs = runsByAthlete.get(m.athleteId) ?? [];
    const rows = days.map((d) => ({ date: d.date, status: dayStatus(d.asked, d.date, today, runs.filter((r) => r.date === d.date)) }));
    return {
      ...who, days: rows,
      doneCount: rows.filter((r) => r.status === 'done' || r.status === 'partial').length,
      // Today is due once it was run: until the day is over nobody is behind on it.
      dueCount: rows.filter((r) => r.status === 'done' || r.status === 'partial' || r.status === 'missed').length,
      noMarks: null,
      waitingForCoach,
    };
  });
}

/** The pack's group plan for the plan week containing `today` (Sunday anchor). Throws PackLaneUnknownError when nobody can say which is its own, and when the plan was not read: neither is an empty week. `published`: is the club's week out. Without it an empty day is not a rest day. */
export async function packWeekWorkouts(db: SupabaseClient, today: string, packId: string): Promise<{ weekStart: string; published: boolean; workouts: ParsedWorkout[] }> {
  const weekStart = planWeekStartOf(today);
  const { data, error } = await db.from('weekly_plans').select('parsed_workouts, created_at')
    .is('athlete_id', null).eq('week_start_date', weekStart).in('status', [...PLAN_STATUSES])
    .order('created_at', { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  const plan = data?.[0];
  return { weekStart, published: !!plan, workouts: (await packWorkouts(db, plan?.parsed_workouts, packId)) ?? [] };
}

interface RunRow { id: string; athlete_id: string; activity_type: string | null; start_time: string; distance: number | null; duration: number | null; moving_duration: number | null }

/** Members' runs in the plan week (a ride is none; a run with a distance counts also when its time is missing), keyed by athlete, dated by the athlete's own clock. */
export async function weekRuns(db: SupabaseClient, ids: string[], weekStart: string): Promise<Map<string, ActualActivity[]>> {
  const out = new Map<string, ActualActivity[]>();
  if (!ids.length) return out;
  const end = addDaysToDateStr(weekStart, 6);
  const rows = await fetchAllRows<RunRow>((from, to) => db.from('athlete_activities')
    .select('id, athlete_id, activity_type, start_time, distance, duration, moving_duration')
    .in('athlete_id', ids).gte('start_time', `${weekStart}T00:00:00Z`).lte('start_time', `${end}T23:59:59Z`)
    .order('start_time').order('id').range(from, to));
  for (const r of rows) {
    const distance = Number(r.distance) || 0;
    if (distance <= 0 || !isRunActivityType(r.activity_type)) continue;
    const list = out.get(r.athlete_id) ?? [];
    list.push({ id: r.id, date: activityLocalDateStr(r.start_time), distance, duration: Number(r.duration) || 0, movingDuration: r.moving_duration ?? null });
    out.set(r.athlete_id, list);
  }
  return out;
}
