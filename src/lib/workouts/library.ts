/**
 * T122: the workout library — every workout that goes into `weekly_plans`, saved once
 * (migration 406, `workout_library`), so the staff can find "that 6 × 1 km we did in March"
 * by type, distance and pack instead of scrolling old weeks.
 *
 * ── Writing ─────────────────────────────────────────────────────────────────────
 * `saveWorkoutsToLibrary` is called after every write of `weekly_plans.parsed_workouts`
 * (POST/PATCH /api/plans, import-program, reimport, the plan builder's group and trainee
 * writes). It is best effort and never throws: the library is a by-product of saving a plan
 * and must never fail the save. Off (flag `workout_library`, club scope, default off), or
 * before migration 406 is applied, it does nothing.
 *
 * One row per distinct workout per pack: the fingerprint is a hash of the pack and the
 * workout's content (name, description, steps), NOT its day or its week, so the same session
 * written into five weeks is one row whose `last_seen_at` / `source_plan_id` move forward.
 * Published artifacts (clipboard image/text), auto-fix notes and pace adjustments are left
 * out of both the fingerprint and the stored copy.
 *
 * ── Reading ─────────────────────────────────────────────────────────────────────
 * `readWorkoutLibrary` backs GET /api/workouts/library (staff). A missing table answers
 * `{ available: false }`, never the raw PostgREST error.
 */
import { createHash } from 'node:crypto';
import type { ParsedWorkout } from '@/lib/ai/types';
import { classifyWorkout, type WorkoutType } from '@/lib/plans/session-summary';
import { workoutDistanceMeters } from '@/lib/workout-distance';
import { workoutDurationSec } from '@/lib/workout-duration';
import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;

export const WORKOUT_LIBRARY_FEATURE = 'workout_library' as const;
export const WORKOUT_LIBRARY_TABLE = 'workout_library';

/** The library's types — classifyWorkout's, without `rest` (an empty day is never a workout). */
export const LIBRARY_TYPES = ['long_run', 'intervals', 'tempo', 'fartlek', 'progressive', 'easy'] as const;
export type LibraryType = (typeof LIBRARY_TYPES)[number];

export function isLibraryType(v: unknown): v is LibraryType {
  return typeof v === 'string' && (LIBRARY_TYPES as readonly string[]).includes(v);
}

/** Is the club saving workouts to the library? Club scope; a failed read is OFF. */
export async function workoutLibraryOn(db?: Db): Promise<boolean> {
  try {
    const { rows, failed } = await readEnablementRows([WORKOUT_LIBRARY_FEATURE], db as never);
    if (failed) return false;
    return resolveClubScope(WORKOUT_LIBRARY_FEATURE, rows ?? []);
  } catch {
    return false;
  }
}

/** A row of `workout_library` as written. */
export interface LibraryRow {
  fingerprint: string;
  name: string;
  workout_type: LibraryType;
  distance_km: number | null;
  duration_sec: number | null;
  group_number: number | null;
  workout: Record<string, unknown>;
  source_plan_id: string | null;
  last_seen_at: string;
}

/** Keys that are about one week's copy (its day, its artifacts, its fixes), not the workout. */
const WEEK_KEYS = new Set([
  'dayOfWeek', 'workoutKey', 'originalKey', 'partIndex', 'partCount', 'clipboardImageUrl', 'clipboardText',
  'autoFixes', 'paceAdjust', 'daySession',
]);

/** The workout as the library keeps it: what it is, without where and when it ran. */
export function libraryWorkout(w: ParsedWorkout): Record<string, unknown> {
  return Object.fromEntries(Object.entries(w).filter(([k, v]) => !WEEK_KEYS.has(k) && v !== undefined));
}

/** JSON with sorted keys, so the same workout always hashes the same. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as Record<string, unknown>).sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

export function workoutFingerprint(w: ParsedWorkout, groupNumber: number | null): string {
  return createHash('sha256').update(stable({ g: groupNumber, w: libraryWorkout(w) })).digest('hex');
}

const workoutsOf = (v: unknown): ParsedWorkout[] | null => {
  const w = v && typeof v === 'object' ? (v as { workouts?: unknown }).workouts : undefined;
  return Array.isArray(w) ? (w as ParsedWorkout[]) : null;
};

/** The (pack, workout) pairs of a stored `parsed_workouts`: grouped → packs 1–3; flat → pack null. */
export function planWorkouts(parsed: unknown): Array<{ group: number | null; workout: ParsedWorkout }> {
  const flat = workoutsOf(parsed);
  if (flat) return flat.map((workout) => ({ group: null, workout }));
  const byKey = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
  return [1, 2, 3].flatMap((g) => (workoutsOf(byKey[`group${g}`]) ?? []).map((workout) => ({ group: g, workout })));
}

/** The library rows a plan contributes. Pure. Days with no steps (rest) are not workouts. */
export function libraryRowsFromPlan(parsed: unknown, planId: string | null, now = new Date().toISOString()): LibraryRow[] {
  const seen = new Map<string, LibraryRow>();
  for (const { group, workout } of planWorkouts(parsed)) {
    if (!workout || !Array.isArray(workout.steps) || workout.steps.length === 0) continue;
    const name = String(workout.workoutName || workout.name || '').trim().slice(0, 200);
    if (!name) continue;
    let type: WorkoutType = 'easy';
    let meters = 0;
    let seconds = 0;
    try {
      type = classifyWorkout(workout);
      meters = workoutDistanceMeters(workout);
      seconds = workoutDurationSec(workout);
    } catch {
      // A malformed step leaves the estimates empty; the workout is still worth keeping.
    }
    const fingerprint = workoutFingerprint(workout, group);
    seen.set(fingerprint, {
      fingerprint,
      name,
      workout_type: isLibraryType(type) ? type : 'easy',
      distance_km: meters > 0 ? Math.round(meters / 10) / 100 : null,
      duration_sec: seconds > 0 ? Math.round(seconds) : null,
      group_number: group,
      workout: libraryWorkout(workout),
      source_plan_id: planId,
      last_seen_at: now,
    });
  }
  return [...seen.values()];
}

/**
 * Save a plan's workouts to the library. Best effort: never throws, never slows a save by
 * more than the flag read when the flag is off.
 */
export async function saveWorkoutsToLibrary(db: Db, plan: { planId: string | null | undefined; parsed: unknown }): Promise<void> {
  try {
    if (!(await workoutLibraryOn(db))) return;
    const rows = libraryRowsFromPlan(plan.parsed, plan.planId ? String(plan.planId) : null);
    if (rows.length === 0) return;
    const { error } = await db.from(WORKOUT_LIBRARY_TABLE).upsert(rows, { onConflict: 'fingerprint' });
    if (error && !isMissingTable(error)) console.warn('[workout-library] save failed:', error.message);
  } catch (err) {
    console.warn('[workout-library] save failed:', err);
  }
}

export interface LibraryFilters {
  type?: LibraryType | null;
  minKm?: number | null;
  maxKm?: number | null;
  group?: number | null;
  limit: number;
}

export interface LibraryItem {
  id: string;
  name: string;
  type: LibraryType;
  distanceKm: number | null;
  durationSec: number | null;
  group: number | null;
  workout: Record<string, unknown>;
  sourcePlanId: string | null;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
}

export type LibraryRead = { available: true; items: LibraryItem[] } | { available: false; items: [] };

export const LIBRARY_SELECT = 'id, name, workout_type, distance_km, duration_sec, group_number, workout, source_plan_id, first_seen_at, last_seen_at';

/** The library, filtered, newest-seen first. Missing table → `{ available: false }`; any other error throws. */
export async function readWorkoutLibrary(db: Db, f: LibraryFilters): Promise<LibraryRead> {
  let q = db.from(WORKOUT_LIBRARY_TABLE).select(LIBRARY_SELECT);
  if (f.type) q = q.eq('workout_type', f.type);
  // A workout with no pack (a flat week, group_number null) is club-wide: it belongs to every pack's list.
  // `f.group` is validated as an integer by the route, so it is safe inside the PostgREST `or` string.
  if (f.group != null) q = q.or(`group_number.eq.${Math.trunc(f.group)},group_number.is.null`);
  if (f.minKm != null) q = q.gte('distance_km', f.minKm);
  if (f.maxKm != null) q = q.lte('distance_km', f.maxKm);
  const { data, error } = await q.order('last_seen_at', { ascending: false }).limit(f.limit);
  if (error) {
    if (isMissingTable(error)) return { available: false, items: [] };
    throw error;
  }
  const items = ((data || []) as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    name: String(r.name ?? ''),
    type: (isLibraryType(r.workout_type) ? r.workout_type : 'easy') as LibraryType,
    distanceKm: r.distance_km == null ? null : Number(r.distance_km),
    durationSec: r.duration_sec == null ? null : Number(r.duration_sec),
    group: r.group_number == null ? null : Number(r.group_number),
    workout: (r.workout ?? {}) as Record<string, unknown>,
    sourcePlanId: (r.source_plan_id as string | null) ?? null,
    firstSeenAt: (r.first_seen_at as string | null) ?? null,
    lastSeenAt: (r.last_seen_at as string | null) ?? null,
  }));
  return { available: true, items };
}
