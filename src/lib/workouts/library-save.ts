/**
 * "שמירה לספר": one workout into the workout library because somebody asked for it, not because its week went out.
 *
 * Unlike the save that follows a publish (./library, best effort, after the reply) this one is waited for and says what
 * happened. It only ever adds: a row that is there is never written over.
 *
 * What is stored is built from an allow-list, so a field added to a plan later stays out until somebody puts it in here.
 * The description and the notes are words a coach may have written about a person, so they go in only when asked for. A note
 * that is nothing but the coach's pace notation ("3:30 (3:40) ((3:50))") is the workout itself and always stays, and of a note
 * that is left out the paces in it stay (`pacesOf`).
 */
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import { libraryRowsFromPlan, stable, WORKOUT_LIBRARY_TABLE } from './library';

type Db = ReturnType<typeof createServerClient>;
type Json = Record<string, unknown>;

const STEP_TYPES: ReadonlySet<string> = new Set(['warmup', 'interval', 'rest', 'recovery', 'cooldown', 'active']);
const DURATIONS: ReadonlySet<string> = new Set(['distance', 'time', 'open']);
const TARGETS: ReadonlySet<string> = new Set(['pace', 'heart_rate', 'no_target']);
const NUMBERS = ['durationValue', 'durationMaxValue', 'targetPaceMinPerKm', 'targetPaceMaxPerKm', 'targetHrMinPct', 'targetHrMaxPct', 'repeatCount'] as const;
const BANDS = ['group2Pace', 'group3Pace', 'group2HeartRate', 'group3HeartRate'] as const;
const MOST_STEPS = 60;
const LONGEST_NAME = 200;
const LONGEST_NOTE = 2000;
const PACES_ONLY = /^[\d\s:()\-–—]*\d:\d{2}[\d\s:()\-–—]*$/;

const DASH = '\\s*[-–—]\\s*';
const PACE = `\\d{1,2}:[0-5]\\d(?:${DASH}\\d{1,2}:[0-5]\\d)?(?![\\d:])`;
const PACES_IN = new RegExp(`(?<![\\d:])${PACE}(\\s*\\(${PACE}\\))?(\\s*\\(\\(${PACE}\\)\\))?`, 'g');

/** Right before a time: "בשעה 6:30" is when, not how fast. "ב־" is either: on a run by distance, under 5:00 is a pace ("לרוץ ב-3:50"). */
const HOUR_BEFORE = /בשעה\s*$/;
const AT_BEFORE = /(?:^|[^א-ת])ב\s*[-־–—]\s*$/;

/**
 * The paces of a note without its words: "קצב 3:50 (4:00) ((4:10))" → "3:50 (4:00) ((4:10))". The packs' notation is always a
 * pace. A time alone may be a length, and without its words nobody could tell. It stays only on a step with no pace of its own:
 * the one the note calls a pace ("2:00 חזק, קצב 3:20" → "3:20"), or, on a run measured in distance, the first ("3:50 אחיד").
 */
function pacesOf(note: string, step: Json): string {
  const found = [...note.matchAll(PACES_IN)];
  const packs = found.find((m) => m[1] || m[2]);
  if (packs) return packs[0];
  if (positive(step.targetPaceMinPerKm) || positive(step.targetPaceMaxPerKm)) return '';
  const isBlock = Array.isArray(step.repeatSteps) && step.repeatSteps.length > 0;
  const isRun = step.durationType === 'distance' && !isBlock && step.type !== 'rest' && step.type !== 'recovery';
  const times = found.filter((m) => {
    const before = note.slice(0, m.index);
    if (HOUR_BEFORE.test(before)) return false;
    return !AT_BEFORE.test(before) || (isRun && parseInt(m[0], 10) < 5);
  });
  const word = note.indexOf('קצב');
  const named = word < 0 ? undefined
    : times.find((m) => m.index > word) ?? times.find((m) => note.slice(m.index + m[0].length, word).trim() === '');
  if (named) return named[0];
  return isRun ? times[0]?.[0] ?? '' : '';
}

const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const words = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, LONGEST_NOTE) : '');

function bookStep(v: unknown, order: number, keepNotes: boolean): WorkoutStep | null {
  if (!isObject(v) || !STEP_TYPES.has(String(v.type)) || !DURATIONS.has(String(v.durationType))) return null;
  const out: Json = { order, type: v.type, durationType: v.durationType, targetType: TARGETS.has(String(v.targetType)) ? v.targetType : 'no_target' };
  for (const k of NUMBERS) if (positive(v[k])) out[k] = v[k];
  for (const k of BANDS) {
    const band = v[k];
    if (isObject(band) && positive(band.min) && positive(band.max)) out[k] = { min: band.min, max: band.max };
  }
  if (typeof v.targetZone === 'string' && /^[a-z_]{1,30}$/.test(v.targetZone)) out.targetZone = v.targetZone;
  const note = words(v.notes);
  const kept = keepNotes || PACES_ONLY.test(note) ? note : pacesOf(note, v);
  if (kept) out.notes = kept;
  if (Array.isArray(v.repeatSteps) && v.repeatSteps.length) {
    const steps = bookSteps(v.repeatSteps, keepNotes);
    if (!steps) return null;
    out.repeatSteps = steps;
  } else if (v.durationType !== 'open' && !out.durationValue) {
    return null; // a distance or a time that says no amount
  }
  return out as unknown as WorkoutStep;
}

function bookSteps(v: unknown, keepNotes: boolean): WorkoutStep[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MOST_STEPS) return null;
  const out = v.map((s, i) => bookStep(s, i + 1, keepNotes));
  return out.every((s): s is WorkoutStep => s !== null) ? out : null;
}

/** The workout as the book may keep it; null = it has no name, no steps, or a step that cannot be read. Pure. */
export function bookWorkout(v: unknown, keepNotes: boolean): ParsedWorkout | null {
  if (!isObject(v)) return null;
  const name = typeof v.name === 'string' ? v.name.trim() : '';
  const steps = bookSteps(v.steps, keepNotes);
  if (!name || name.length > LONGEST_NAME || !steps) return null;
  const description = keepNotes ? words(v.description) : '';
  // dayOfWeek is the type's own requirement; the library drops it from the stored copy.
  return { dayOfWeek: 0, name, ...(description ? { description } : {}), steps };
}

/** What two copies are compared by: the content alone, without the figures that are worked out from a whole week. */
const contentOf = (v: unknown): string | null => {
  const w = bookWorkout(v, true);
  return w && stable({ description: w.description ?? '', steps: w.steps });
};

export interface BookTwin { id: string; name: string; type: string; distanceKm: number | null }
export type BookSave =
  | { outcome: 'saved'; item: BookTwin }
  | { outcome: 'already' }
  | { outcome: 'same_name'; items: BookTwin[] }
  | { outcome: 'not_ready' };

const twin = (r: Json): BookTwin => ({
  id: String(r.id), name: String(r.name ?? ''), type: String(r.workout_type ?? 'easy'), distanceKm: r.distance_km == null ? null : Number(r.distance_km),
});

/** Adds `workout` for the whole club (no pack, no plan). A database error other than a missing table throws. */
export async function saveToBook(db: Db, workout: ParsedWorkout, sameNameOk: boolean): Promise<BookSave> {
  const [row] = libraryRowsFromPlan(normalizeParsedWorkouts({ workouts: [workout] }), null);
  if (!row) throw new Error('no library row for a workout that was read');

  const there = await db.from(WORKOUT_LIBRARY_TABLE)
    .select('id, name, workout_type, distance_km, group_number, workout').eq('name', row.name).order('last_seen_at', { ascending: false }).limit(50);
  if (there.error) {
    if (isMissingTable(there.error)) return { outcome: 'not_ready' };
    throw there.error;
  }
  const rows = (there.data ?? []) as unknown as Json[];
  const content = contentOf(row.workout); // as it would be stored: the plan's own repairs are in it
  if (rows.some((r) => r.group_number == null && contentOf(r.workout) === content)) return { outcome: 'already' };
  if (rows.length && !sameNameOk) return { outcome: 'same_name', items: rows.slice(0, 5).map(twin) };

  const { data, error } = await db.from(WORKOUT_LIBRARY_TABLE).insert(row as never).select('id, name, workout_type, distance_km').single();
  if (error) {
    // The same content, saved by somebody else in between (the key is unique).
    if ((error as { code?: string }).code === '23505') return { outcome: 'already' };
    if (isMissingTable(error)) return { outcome: 'not_ready' };
    throw error;
  }
  return { outcome: 'saved', item: twin(data as unknown as Json) };
}
