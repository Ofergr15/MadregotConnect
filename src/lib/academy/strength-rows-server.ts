import type { createServerClient } from '@/lib/supabase/server';
import { activityLocalDateStr, addDaysToDateStr } from '@/lib/utils';
import { isFeatureEnabled } from '@/lib/features/server';
import { STRENGTH_TYPE } from '@/lib/activities/kinds';
import { isStrengthSession, strengthVerdicts, type StrengthDay, type StrengthVerdict } from '@/lib/activities/strength-adherence';
import { classifyWorkout } from '@/lib/plans/session-summary';
import type { ParsedWorkout } from '@/lib/ai/types';

/**
 * FX-1: a planned academy row that is a strength session opens the logged session that closed it.
 * One rule for every academy read that hands out week rows — GET api/academy/me (the trainee home),
 * GET api/academy/week-board (the week board and the coach's M7 month) and GET api/academy/workout
 * (the day sheet the month board and the feedback history open): the week's strength verdict
 * (strength-adherence strengthVerdicts, the planned-day-or-next rule, GET api/activities/strength/week),
 * gated on the CALLER's strength_training flag. Who may read the athlete is each route's own gate.
 */

/** The row shape the three routes share (report.ts graded rows). */
interface StrengthRowLike {
  date: string;
  name: string;
  detail?: { workout: ParsedWorkout };
}

/** The optional fields a row carries. All absent = an older payload; an older app ignores them. */
export interface StrengthRowFields {
  kind?: string;
  strengthActivityId?: string;
  strengthDurationSec?: number;
}

/** A strength row: its name, or the plan's own name/description (what the week's session is called). */
export function isStrengthRow(w: StrengthRowLike): boolean {
  return isStrengthSession(w.name) || isStrengthSession(w.detail?.workout.name) || isStrengthSession(w.detail?.workout.description);
}

/** The planned session's type (classifyWorkout), null when there is no plan detail or it can't be read. */
function sessionType(workout: ParsedWorkout | undefined): string | null {
  if (!workout) return null;
  try { return classifyWorkout(workout); } catch { return null; }
}

/**
 * The trainee's strength sessions for the plan week and the Sunday after — the rows GET
 * api/activities/strength/week answers for them (dates, durations, ids; no sets). Empty when the
 * caller's strength_training flag is off, as that route; a read error is "none", never a failed read.
 */
export async function loadStrengthDays(
  supabase: ReturnType<typeof createServerClient>,
  athleteId: string,
  weekStart: string,
  callerId: string | null | undefined,
): Promise<StrengthDay[]> {
  try {
    if (!(await isFeatureEnabled('strength_training', callerId, supabase))) return [];
    const { data, error } = await supabase.from('athlete_activities')
      .select('id, start_time, duration')
      .eq('athlete_id', athleteId).eq('activity_type', STRENGTH_TYPE)
      .gte('start_time', `${weekStart}T00:00:00`).lt('start_time', `${addDaysToDateStr(weekStart, 8)}T00:00:00`);
    if (error) return [];
    return ((data || []) as Array<{ id: string; start_time: string; duration: number | null }>)
      .map((a) => ({ date: activityLocalDateStr(a.start_time), durationSec: a.duration ?? 0, activityId: a.id }));
  } catch {
    return [];
  }
}

/**
 * The week's strength verdicts by planned date, over ALL the week's strength rows (one session closes
 * one day at most, so a single day is judged with its week). No strength row = no read at all.
 * `others`: the days' other workouts (same-day.ts). A logged session no row has closes one of them; `of` is that
 * workout's own verdict, in the shape `strengthRowFields` reads.
 */
export async function weekStrength<T extends StrengthRowLike>(
  supabase: ReturnType<typeof createServerClient>,
  athleteId: string,
  weekStart: string,
  rows: StrengthRowLike[],
  others: T[],
  callerId: string | null | undefined,
): Promise<{ byDate: Map<string, StrengthVerdict>; of: (w: T) => Map<string, StrengthVerdict> }> {
  const dates = rows.filter(isStrengthRow).map((w) => w.date);
  const second = others.filter(isStrengthRow).sort((a, b) => a.date.localeCompare(b.date));
  if (!dates.length && !second.length) return { byDate: new Map(), of: () => new Map() };
  const sessions = await loadStrengthDays(supabase, athleteId, weekStart, callerId);
  const byDate = new Map(strengthVerdicts(dates, sessions).map((v) => [v.plannedDate, v]));
  const taken = new Set([...byDate.values()].map((v) => v.activityId));
  const verdicts = strengthVerdicts(second.map((w) => w.date), sessions.filter((s) => !taken.has(s.activityId)));
  return { byDate, of: (w) => { const i = second.indexOf(w); return i < 0 ? new Map() : new Map([[w.date, verdicts[i]]]); } };
}

/** Its rows alone, for a caller with no other workouts to answer for. */
export const strengthVerdictsByDate = async (
  supabase: ReturnType<typeof createServerClient>,
  athleteId: string,
  weekStart: string,
  rows: StrengthRowLike[],
  callerId: string | null | undefined,
): Promise<Map<string, StrengthVerdict>> => (await weekStrength(supabase, athleteId, weekStart, rows, [], callerId)).byDate;

/** A row's optional fields: kind always when known; the session id + length only on a done strength row. */
export function strengthRowFields(w: StrengthRowLike, byDate: Map<string, StrengthVerdict>): StrengthRowFields {
  const out: StrengthRowFields = {};
  const strength = isStrengthRow(w);
  const kind = strength ? 'strength' : sessionType(w.detail?.workout);
  if (kind) out.kind = kind;
  const verdict = strength ? byDate.get(w.date) : undefined;
  if (verdict?.done && verdict.activityId) {
    out.strengthActivityId = verdict.activityId;
    if (verdict.durationSec != null) out.strengthDurationSec = verdict.durationSec;
  }
  return out;
}
