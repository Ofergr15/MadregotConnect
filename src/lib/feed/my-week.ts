// ── "השבוע שלי" — the top of the feed (T124, Roi 12.12 item 5) ───────────────
//
// The caller's own pack: this plan week's workouts (Sunday anchor), today's session picked
// out, the coach's note on each ("why" = the workout's `description`, the coach's own text),
// and the next two club events. Member-visible, own pack only: the pack is read off the
// caller's athlete row, never from the request.

import type { SupabaseClient } from '@supabase/supabase-js';
import { extractWorkouts } from '@/lib/academy/report';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { planDayKey } from '@/lib/plans/workout-parsing';
import { projectEvents } from '@/lib/events/lifecycle';
import { planWeekStartOf, resolveGroup } from '@/lib/utils';
import type { ParsedWorkout } from '@/lib/ai/types';

export const MY_WEEK_FEATURE = 'feed_my_week' as const;

export interface MyWeekDay { date: string; dayOfWeek: number; title: string; why: string | null; isToday: boolean }
export interface MyWeekEvent { id: string; kind: string; name: string; date: string; endDate: string | null; startTime: string | null; location: string | null }

export function weekDays(weekStart: string, workouts: ParsedWorkout[], today: string): MyWeekDay[] {
  return workouts
    .filter((w) => Number.isInteger(w.dayOfWeek) && w.dayOfWeek >= 0 && w.dayOfWeek <= 6)
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek)
    .map((w) => {
      const date = planDayKey(weekStart, w.dayOfWeek);
      const why = typeof w.description === 'string' && w.description.trim() ? w.description.trim() : null;
      return { date, dayOfWeek: w.dayOfWeek, title: w.workoutName || w.name || '', why, isToday: date === today };
    });
}

interface EventRow { id: string; kind: string; name: string; date: string; end_date?: string | null; start_time?: string | null; location?: string | null; status?: string | null; publish_at?: string | null; pending?: unknown; [k: string]: unknown }

export function toEvent(r: EventRow): MyWeekEvent {
  return {
    id: r.id, kind: r.kind, name: r.name, date: r.date, endDate: r.end_date ?? null,
    startTime: r.start_time ? String(r.start_time).slice(0, 5) : null, location: r.location ?? null,
  };
}

export async function callerPack(db: SupabaseClient, athleteId: string): Promise<{ id: string; name: string; groupIndex: number } | null> {
  const { data } = await db.from('athletes').select('group_id, groups!group_id(id, name)').eq('id', athleteId).maybeSingle();
  const raw = (data as { groups?: { id: string; name: string } | Array<{ id: string; name: string }> | null } | null)?.groups;
  const g = Array.isArray(raw) ? raw[0] : raw;
  if (!g?.id) return null;
  const idx = resolveGroup(g.name).index;
  return { id: g.id, name: g.name, groupIndex: idx >= 0 ? idx + 1 : 0 };
}

/**
 * `weekStart`: the plan week to read. The route passes `getDisplayWeekStart(now)` (Q-208/Q-220),
 * so from Saturday 20:00 Israel the card is next week's, together with השבוע and the profile.
 */
export async function packWeek(db: SupabaseClient, today: string, groupIndex: number, weekStart: string = planWeekStartOf(today)): Promise<{ weekStart: string; workouts: ParsedWorkout[] }> {
  const { data } = await db.from('weekly_plans').select('parsed_workouts, created_at')
    .is('athlete_id', null).eq('week_start_date', weekStart).in('status', [...PLAN_STATUSES])
    .order('created_at', { ascending: false }).limit(1);
  const plan = data?.[0];
  return { weekStart, workouts: plan ? extractWorkouts(plan.parsed_workouts, groupIndex >= 1 ? groupIndex : 1) : [] };
}

/** Next `n` events still on from today, as this caller may see them (drafts only for staff). */
export async function nextEvents(db: SupabaseClient, today: string, isStaff: boolean, n = 2): Promise<MyWeekEvent[]> {
  const { data, error } = await db.from('events').select('*')
    .or(`end_date.gte.${today},and(end_date.is.null,date.gte.${today})`)
    .order('date', { ascending: true }).limit(20);
  if (error) return [];
  return projectEvents((data || []) as EventRow[], isStaff, new Date()).slice(0, n).map(toEvent);
}
