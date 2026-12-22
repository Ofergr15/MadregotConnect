/**
 * Reads for the club plan-week tools (F-12, TP #8): the club's stored week, and one library
 * workout ready to go into a day of it. Every read here is one the same staff caller can
 * already make: the club week (GET /api/plans, staff), the academy book (GET
 * /api/academy/library, staff: the canon plus the caller's own shelf) and the club library
 * (GET /api/workouts/library, staff, flag `workout_library`).
 */

import type { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { COACH_ID } from '@/lib/constants';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { resolveLibraryWorkout, type LibraryStep } from '@/lib/academy/library';
import { LIBRARY_SELECT, WORKOUT_LIBRARY_TABLE, workoutLibraryOn } from '@/lib/workouts/library';
import { PACKS, type Pack } from './club-week-tools';

type Db = ReturnType<typeof createServerClient>;

export interface ClubWeekRow {
  id: string;
  week_start_date: string;
  parsed_workouts: unknown;
  status: string;
  created_at: string;
}

/** The club's week (athlete_id null) for a Sunday, the newest row when there are two. */
export async function loadClubWeek(db: Db, weekStart: string): Promise<ClubWeekRow | null> {
  const { data, error } = await db
    .from('weekly_plans')
    .select('id, week_start_date, parsed_workouts, status, created_at')
    .eq('coach_id', COACH_ID)
    .eq('week_start_date', weekStart)
    .is('athlete_id', null)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw error;
  return ((data || []) as ClubWeekRow[])[0] ?? null;
}

export type LibrarySource = 'academy' | 'club';

export type Thresholds = Partial<Record<Pack | 'all', number>>;

export type LibraryPick =
  | { ok: true; name: string; workouts: Partial<Record<Pack | 'all', ParsedWorkout>>; skipped: Array<{ pack: Pack | 'all'; reason: 'no-threshold' }> }
  | { ok: false; reason: 'not-found' | 'library-off' | 'not-set-up' };

/**
 * One library entry as workouts per pack.
 *
 *  - `academy`: the book stores intensities, never paces (lib/academy/library.ts), so each
 *    pack gets its own copy priced at the threshold the coach gave for it
 *    (`resolveLibraryWorkout`). A pack with no threshold is skipped, never priced by a guess.
 *    Visible entries are the canon plus the caller's own shelf, as on GET /api/academy/library.
 *  - `club`: `workout_library` keeps the workout as the club week had it, already priced for
 *    its pack. An entry from a pack goes to that pack; a club-wide one (no pack) to all.
 *    The library's own flag (`workout_library`, club scope) must be on.
 */
export async function pickLibraryWorkout(
  db: Db,
  opts: { source: LibrarySource; entryId: string; dayOfWeek: number; thresholds: Thresholds; callerId: string | null },
): Promise<LibraryPick> {
  if (opts.source === 'club') {
    if (!(await workoutLibraryOn(db))) return { ok: false, reason: 'library-off' };
    const { data, error } = await db.from(WORKOUT_LIBRARY_TABLE).select(LIBRARY_SELECT).eq('id', opts.entryId).maybeSingle();
    if (error) {
      if (isMissingTable(error)) return { ok: false, reason: 'not-set-up' };
      throw error;
    }
    if (!data) return { ok: false, reason: 'not-found' };
    const row = data as { name?: string; group_number?: number | null; workout?: Record<string, unknown> };
    const workout = { ...(row.workout || {}), dayOfWeek: opts.dayOfWeek } as unknown as ParsedWorkout;
    if (!workout.name) workout.name = String(row.name || '');
    const g = row.group_number;
    const key: Pack | 'all' = g === 1 || g === 2 || g === 3 ? g : 'all';
    return { ok: true, name: String(row.name || ''), workouts: { [key]: workout }, skipped: [] };
  }

  const { data, error } = await db
    .from('academy_workout_library')
    .select('id, scope, owner_id, name, notes, steps')
    .eq('id', opts.entryId)
    .is('archived_at', null)
    .maybeSingle();
  if (error) {
    if (isMissingTable(error)) return { ok: false, reason: 'not-set-up' };
    throw error;
  }
  const row = data as { scope?: string; owner_id?: string | null; name?: string; notes?: string | null; steps?: unknown } | null;
  // The canon, or the caller's own shelf — another coach's private draft is "not found".
  if (!row || !(row.scope === 'academy' || (opts.callerId && row.owner_id === opts.callerId))) {
    return { ok: false, reason: 'not-found' };
  }
  const entry = { name: String(row.name || ''), notes: row.notes ?? null, steps: (Array.isArray(row.steps) ? row.steps : []) as LibraryStep[] };
  const workouts: Partial<Record<Pack | 'all', ParsedWorkout>> = {};
  const skipped: Array<{ pack: Pack | 'all'; reason: 'no-threshold' }> = [];
  for (const k of [...PACKS, 'all'] as Array<Pack | 'all'>) {
    if (!(k in opts.thresholds)) continue;
    const w = resolveLibraryWorkout(entry, { thresholdPaceSec: opts.thresholds[k] ?? null, dayOfWeek: opts.dayOfWeek });
    if (w) workouts[k] = w;
    else skipped.push({ pack: k, reason: 'no-threshold' });
  }
  return { ok: true, name: entry.name, workouts, skipped };
}
