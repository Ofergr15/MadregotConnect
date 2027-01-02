/**
 * T122: the workout library — every workout that goes into `weekly_plans`, saved once
 * (migration 406, `workout_library`), so the staff can find "that 6 × 1 km we did in March"
 * by type, distance and pack instead of scrolling old weeks.
 *
 * ── Writing ─────────────────────────────────────────────────────────────────────
 * `saveWorkoutsToLibrary` is called after every write of `weekly_plans.parsed_workouts`
 * (POST/PATCH /api/plans, import-program, reimport, the plan builder's group and trainee
 * writes), after the one-day session is saved and after a personal race workout. It is best
 * effort, runs after the reply and never throws: the library is a by-product of saving a plan
 * and must never fail or slow the save. While `workout_library` is off for the club AND for the
 * person who is saving, or before migration 406 is applied, it does nothing.
 *
 * A workout written for one trainee goes in as its structure only, or not at all
 * (./library-personal): no person, words, paces, heart rate or plan.
 *
 * One row per distinct workout per pack: the fingerprint is a hash of the pack and the
 * workout's content (name, description, steps), NOT its day or its week, so the same session
 * written into five weeks is one row whose `last_seen_at` / `source_plan_id` move forward.
 * Published artifacts (clipboard image/text), auto-fix notes and pace adjustments are left
 * out of both the fingerprint and the stored copy.
 *
 * ── Reading ─────────────────────────────────────────────────────────────────────
 * `readWorkoutLibrary` backs GET /api/workouts/library (staff with the switch on). A missing
 * table answers `{ available: false }`, never the raw PostgREST error. A trainee's structure is
 * left out when a club workout with the same structure is in the same answer.
 */
import { createHash } from 'node:crypto';
import { after } from 'next/server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { classifyWorkout, type WorkoutType } from '@/lib/plans/session-summary';
import { workoutDistanceMeters } from '@/lib/workout-distance';
import { workoutDurationSec } from '@/lib/workout-duration';
import { athleteFacts, readEnablementRows } from '@/lib/features/server';
import { resolveClubScope, resolveFeature } from '@/lib/features/flags';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import { personalWorkout, structureFingerprint } from './library-personal';
import { errorCode } from '@/lib/errors/swallowed';

type Db = ReturnType<typeof createServerClient>;

export const WORKOUT_LIBRARY_FEATURE = 'workout_library' as const;
export const WORKOUT_LIBRARY_TABLE = 'workout_library';

/** The library's types — classifyWorkout's, without `rest` (an empty day is never a workout). */
export const LIBRARY_TYPES = ['long_run', 'intervals', 'tempo', 'fartlek', 'progressive', 'easy'] as const;
export type LibraryType = (typeof LIBRARY_TYPES)[number];

export function isLibraryType(v: unknown): v is LibraryType {
  return typeof v === 'string' && (LIBRARY_TYPES as readonly string[]).includes(v);
}

/**
 * Is the library on for this person: on for the club, or on for them (24.12: the switch is given
 * to people one by one)? `athleteId` null = only the club's switch counts. A failed read is OFF.
 * It says nothing about WHO they are: the staff gate stays with the caller.
 */
export async function workoutLibraryOn(db: Db, athleteId: string | null): Promise<boolean> {
  return librarySwitchOn(db, WORKOUT_LIBRARY_FEATURE, athleteId);
}

/** The same question for one of the library's switches. */
export async function librarySwitchOn(
  db: Db, feature: typeof WORKOUT_LIBRARY_FEATURE | 'workout_library_save' | 'workout_book_history' | 'workout_book_no_duplicates' | 'workout_book_tidy', athleteId: string | null,
): Promise<boolean> {
  try {
    const { rows, failed } = await readEnablementRows([feature], db as never);
    if (failed || !rows?.length) return false;
    if (resolveClubScope(feature, rows)) return true;
    const facts = athleteId ? await athleteFacts(athleteId, db as never) : null;
    return !!facts && resolveFeature(feature, rows, facts).enabled;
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
  'dayOfWeek', 'workoutKey', 'originalKey', 'partIndex', 'dayPlace', 'partCount', 'clipboardImageUrl', 'clipboardText',
  'autoFixes', 'paceAdjust', 'pacedFor', 'daySession',
]);

/** The workout as the library keeps it: what it is, without where and when it ran. */
export function libraryWorkout(w: ParsedWorkout): Record<string, unknown> {
  return Object.fromEntries(Object.entries(w).filter(([k, v]) => !WEEK_KEYS.has(k) && v !== undefined));
}

/** JSON with sorted keys, so the same workout always hashes the same. */
export function stable(v: unknown): string {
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

/**
 * The library rows a plan contributes. Pure. Days with no steps (rest) are not workouts.
 * `personal` = the plan was written for one trainee: structure only, no pack and no plan id.
 */
export function libraryRowsFromPlan(
  parsed: unknown, planId: string | null, now = new Date().toISOString(), { personal = false }: { personal?: boolean } = {},
): LibraryRow[] {
  const seen = new Map<string, LibraryRow>();
  for (const { group: pack, workout: written } of planWorkouts(parsed)) {
    // From here on a trainee's own workout is not in reach, so the estimates cannot come from their paces.
    const workout = personal ? personalWorkout(written) : written;
    const group = personal ? null : pack;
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
    const fingerprint = personal ? structureFingerprint(workout.steps) : workoutFingerprint(workout, group);
    if (!fingerprint) continue;
    seen.set(fingerprint, {
      fingerprint,
      name,
      workout_type: isLibraryType(type) ? type : 'easy',
      distance_km: meters > 0 ? Math.round(meters / 10) / 100 : null,
      duration_sec: seconds > 0 ? Math.round(seconds) : null,
      group_number: group,
      workout: libraryWorkout(workout),
      source_plan_id: personal ? null : planId,
      last_seen_at: now,
    });
  }
  return [...seen.values()];
}

export interface LibrarySave {
  planId: string | null | undefined;
  parsed: unknown;
  /** Who is saving: the switch is asked for them. Null = nobody known, only the club's switch counts. */
  by: string | null;
  /** Written for one trainee. Required, so no new caller can put a trainee's week in as the club's. */
  personal: boolean;
}

/**
 * Save a plan's workouts to the library. Best effort: never throws, and inside a request it runs
 * after the reply, so the save it follows is neither failed nor slowed by it. Sends nothing.
 */
export async function saveWorkoutsToLibrary(db: Db, plan: LibrarySave): Promise<void> {
  try {
    after(() => writeWorkouts(db, plan));
    return;
  } catch {
    // Not inside a request (a script, a test): there is no reply to wait for.
  }
  await writeWorkouts(db, plan);
}

async function writeWorkouts(db: Db, plan: LibrarySave): Promise<void> {
  try {
    if (!(await workoutLibraryOn(db, plan.by))) return;
    const rows = libraryRowsFromPlan(plan.parsed, plan.planId ? String(plan.planId) : null, undefined, { personal: plan.personal });
    if (rows.length === 0) return;
    const { error } = await db.from(WORKOUT_LIBRARY_TABLE).upsert(rows, { onConflict: 'fingerprint' });
    if (error && !isMissingTable(error)) console.warn('[workout-library] save failed:', error.message);
  } catch (err) {
    console.warn('[workout-library] save failed:', errorCode(err));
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

export type LibraryRead = { available: true; items: LibraryItem[]; more: boolean } | { available: false; items: []; more?: undefined };

export const LIBRARY_SELECT = 'id, fingerprint, name, workout_type, distance_km, duration_sec, group_number, workout, source_plan_id, first_seen_at, last_seen_at';

/**
 * Without the trainees' structures that a club workout in the same list already shows. A trainee's
 * row is known by its key: it is the key of its own structure, which a club row's never is.
 */
export function withoutTwins<R extends Record<string, unknown>>(rows: R[]): R[] {
  const structure = new Map(rows.map((r) => [r, structureFingerprint((r.workout as { steps?: unknown } | null)?.steps)]));
  const isPersonal = (r: R) => !!r.fingerprint && r.fingerprint === structure.get(r);
  const club = new Set(rows.filter((r) => !isPersonal(r)).map((r) => structure.get(r)));
  return rows.filter((r) => !isPersonal(r) || !club.has(structure.get(r)));
}

/** A row as the staff read it. Who saved it by hand and what it replaces (./library-save) stay on the server. */
export function libraryItem(r: Record<string, unknown>): LibraryItem {
  const workout = { ...((r.workout ?? {}) as Record<string, unknown>) };
  delete workout.savedBy;
  delete workout.replaces;
  return {
    id: String(r.id),
    name: String(r.name ?? ''),
    type: isLibraryType(r.workout_type) ? r.workout_type : 'easy',
    distanceKm: r.distance_km == null ? null : Number(r.distance_km),
    durationSec: r.duration_sec == null ? null : Number(r.duration_sec),
    group: r.group_number == null ? null : Number(r.group_number),
    workout,
    sourcePlanId: (r.source_plan_id as string | null) ?? null,
    firstSeenAt: (r.first_seen_at as string | null) ?? null,
    lastSeenAt: (r.last_seen_at as string | null) ?? null,
  };
}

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
  const rows = (data || []) as Array<Record<string, unknown>>;
  const items = withoutTwins(rows).map(libraryItem);
  // Counted before the twins are left out: a short list is not the end of the library.
  return { available: true, items, more: rows.length >= f.limit };
}
