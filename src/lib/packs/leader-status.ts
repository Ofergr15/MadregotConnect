// ── Pack-leader status (T123, Roi 12.12 item 8) ─────────────────────────────
//
// One screen for a pack leader: this week's pack plan day by day, and per member whether
// they did each day's workout and whether they wrote to the coach and still wait.
//
// What a leader may see is deliberately coarse: a per-day STATUS (done / partial / missed /
// pending / upcoming / rest), never a score, a pace, a verdict or HR. The status is
// `assessWorkout`'s distance row only (academy/adherence.ts) — "did they cover it" — which
// is the one of the four engines that answers attendance rather than quality. Plan week is
// Sunday; a run's day is its own local date (activityLocalDateStr), compared as dates.

import type { SupabaseClient } from '@supabase/supabase-js';
import { assessWorkout, buildPlannedWorkout, type ActualActivity } from '@/lib/academy/adherence';
import { extractWorkouts } from '@/lib/academy/report';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { planDayKey } from '@/lib/plans/workout-parsing';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { activityLocalDateStr, addDaysToDateStr, planWeekStartOf } from '@/lib/utils';
import type { ParsedWorkout } from '@/lib/ai/types';
import type { PackMember } from './server';

export const LEADER_STATUS_FEATURE = 'pack_leader_status' as const;

export type DayStatus = 'done' | 'partial' | 'missed' | 'pending' | 'upcoming' | 'rest';

export interface PlanDay { date: string; dayOfWeek: number; title: string | null; hasWorkout: boolean }
export interface MemberStatus {
  athleteId: string;
  name: string;
  avatarUrl: string | null;
  days: Array<{ date: string; status: DayStatus }>;
  doneCount: number;
  dueCount: number;
  /** Wrote to the coach and still waits for an answer (T120). Null = unknown (not a trainee / Stream down). */
  waitingForCoach: { since: string; waitingHours: number } | null;
}

/** One member, one plan day. `runs` are that member's runs dated that day. */
export function dayStatus(workout: ParsedWorkout | null, date: string, today: string, runs: ActualActivity[]): DayStatus {
  if (!workout) return 'rest';
  if (date > today) return 'upcoming';
  const planned = buildPlannedWorkout(workout, date);
  const target = (planned.distanceMin + planned.distanceMax) / 2;
  const best = runs.length === 0 ? null
    : [...runs].sort((a, b) => (target > 0 ? Math.abs(a.distance - target) - Math.abs(b.distance - target) : b.distance - a.distance))[0];
  if (!best) return date === today ? 'pending' : 'missed';
  const a = assessWorkout(planned, best);
  return a.distance.status === 'under' ? 'partial' : 'done';
}

export function planDays(weekStart: string, workouts: ParsedWorkout[]): Array<PlanDay & { workout: ParsedWorkout | null }> {
  return Array.from({ length: 7 }, (_, dow) => {
    const w = workouts.find((x) => x.dayOfWeek === dow) ?? null;
    return { date: planDayKey(weekStart, dow), dayOfWeek: dow, title: w ? (w.workoutName || w.name || null) : null, hasWorkout: !!w, workout: w };
  });
}

export function buildMemberStatus(
  members: PackMember[],
  days: Array<PlanDay & { workout: ParsedWorkout | null }>,
  runsByAthlete: Map<string, ActualActivity[]>,
  waiting: Map<string, { since: string; waitingHours: number }>,
  today: string,
): MemberStatus[] {
  return members.map((m) => {
    const runs = runsByAthlete.get(m.athleteId) ?? [];
    const rows = days.map((d) => ({ date: d.date, status: dayStatus(d.workout, d.date, today, runs.filter((r) => r.date === d.date)) }));
    return {
      athleteId: m.athleteId, name: m.name, avatarUrl: m.avatarUrl, days: rows,
      doneCount: rows.filter((r) => r.status === 'done' || r.status === 'partial').length,
      dueCount: rows.filter((r) => r.status !== 'rest' && r.status !== 'upcoming').length,
      waitingForCoach: waiting.get(m.athleteId) ?? null,
    };
  });
}

/** The pack's group plan for the plan week containing `today` (Sunday anchor). */
export async function packWeekWorkouts(db: SupabaseClient, today: string, groupIndex: number): Promise<{ weekStart: string; workouts: ParsedWorkout[] }> {
  const weekStart = planWeekStartOf(today);
  const { data } = await db.from('weekly_plans').select('parsed_workouts, created_at')
    .is('athlete_id', null).eq('week_start_date', weekStart).in('status', [...PLAN_STATUSES])
    .order('created_at', { ascending: false }).limit(1);
  const plan = data?.[0];
  return { weekStart, workouts: plan ? extractWorkouts(plan.parsed_workouts, groupIndex >= 1 ? groupIndex : 1) : [] };
}

interface RunRow { id: string; athlete_id: string; start_time: string; distance: number | null; duration: number | null; moving_duration: number | null }

/** Members' runs in the plan week, keyed by athlete, dated by the athlete's own clock. */
export async function weekRuns(db: SupabaseClient, ids: string[], weekStart: string): Promise<Map<string, ActualActivity[]>> {
  const out = new Map<string, ActualActivity[]>();
  if (!ids.length) return out;
  const end = addDaysToDateStr(weekStart, 6);
  const rows = await fetchAllRows<RunRow>((from, to) => db.from('athlete_activities')
    .select('id, athlete_id, start_time, distance, duration, moving_duration')
    .in('athlete_id', ids).gte('start_time', `${weekStart}T00:00:00Z`).lte('start_time', `${end}T23:59:59Z`)
    .order('start_time').order('id').range(from, to));
  for (const r of rows) {
    const list = out.get(r.athlete_id) ?? [];
    list.push({ id: r.id, date: activityLocalDateStr(r.start_time), distance: Number(r.distance) || 0, duration: Number(r.duration) || 0, movingDuration: r.moving_duration ?? null });
    out.set(r.athlete_id, list);
  }
  return out;
}
