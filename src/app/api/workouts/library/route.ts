import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { isLibraryType, LIBRARY_TYPES, librarySwitchOn, readWorkoutLibrary, workoutLibraryOn } from '@/lib/workouts/library';
import { bookWorkout, saveToBook } from '@/lib/workouts/library-save';

export const dynamic = 'force-dynamic';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

// GET /api/workouts/library?type=intervals&minKm=8&maxKm=14&group=2&limit=50
//   -> { available: true, items: LibraryItem[], more: boolean } | { available: false, items: [] }
//
// T122: the workout library (lib/workouts/library.ts) — every workout saved into weekly_plans,
// once per pack, newest-seen first. Staff only (requireStaffCaller), and the switch `workout_library`
// (default off) is on for the club or for the caller: otherwise 404. Before migration 406 is applied: 200 { available: false, items: [] },
// never the raw database error.
//   type  — one of LIBRARY_TYPES (classifyWorkout's types without rest)
//   minKm / maxKm — the estimated distance, km, inclusive
//   group — pack 1–3: that pack's workouts plus the club-wide ones (no pack, from a flat week)
export async function GET(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  if (!(await workoutLibraryOn(db, caller.athleteId))) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });

  const sp = new URL(request.url).searchParams;
  const bad = (error: string) => NextResponse.json({ error, code: 'bad_request' }, { status: 400 });
  const num = (k: string) => {
    const raw = sp.get(k);
    if (raw == null || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : NaN;
  };

  const type = sp.get('type') || null;
  if (type && !isLibraryType(type)) return bad(`type must be one of ${LIBRARY_TYPES.join(', ')}`);
  const minKm = num('minKm');
  const maxKm = num('maxKm');
  if (Number.isNaN(minKm) || Number.isNaN(maxKm) || (minKm != null && minKm < 0) || (maxKm != null && maxKm < 0)) {
    return bad('minKm / maxKm must be non-negative numbers');
  }
  if (minKm != null && maxKm != null && minKm > maxKm) return bad('minKm must not exceed maxKm');
  const group = num('group');
  if (group != null && !(Number.isInteger(group) && group >= 1 && group <= 3)) return bad('group must be 1, 2 or 3');
  const limitRaw = num('limit');
  if (limitRaw != null && !(Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= MAX_LIMIT)) {
    return bad(`limit must be an integer 1–${MAX_LIMIT}`);
  }

  try {
    const read = await readWorkoutLibrary(db, {
      type: type && isLibraryType(type) ? type : null,
      minKm, maxKm, group,
      limit: limitRaw ?? DEFAULT_LIMIT,
    });
    return NextResponse.json(read);
  } catch (err) {
    console.error('[workouts/library] failed:', err);
    return NextResponse.json(internalErrorBody('Failed to load the workout library'), { status: 500 });
  }
}

// POST /api/workouts/library { workout, keepNotes?: boolean, sameName?: boolean }
//   -> 201 { saved: true, item } | 200 { saved: false, already: true } | 409 { code: 'same_name', items }
//
// One workout into the library by a person's own tap, before (or without) its week being published. The gate of GET, and the
// switch `workout_library_save` too. The description and the notes stay out unless `keepNotes` is true. Nothing that is there is
// changed: the same workout again is `already`, and another one under the same name is saved only with `sameName: true`.
export async function POST(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  const open = (await workoutLibraryOn(db, caller.athleteId)) && (await librarySwitchOn(db, 'workout_library_save', caller.athleteId));
  if (!open) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });

  const body = await request.json().catch(() => null) as { workout?: unknown; keepNotes?: unknown; sameName?: unknown } | null;
  const workout = bookWorkout(body?.workout, body?.keepNotes === true);
  if (!workout) return NextResponse.json({ error: 'workout must have a name and steps', code: 'bad_request' }, { status: 400 });

  try {
    const done = await saveToBook(db, workout, body?.sameName === true);
    if (done.outcome === 'saved') return NextResponse.json({ saved: true, item: done.item }, { status: 201 });
    if (done.outcome === 'already') return NextResponse.json({ saved: false, already: true });
    if (done.outcome === 'same_name') {
      return NextResponse.json({ error: 'A workout with this name is in the library', code: 'same_name', items: done.items }, { status: 409 });
    }
    return NextResponse.json({ error: 'The library is not ready', code: 'not_ready' }, { status: 503 });
  } catch (err) {
    console.error('[workouts/library] save failed:', err);
    return NextResponse.json(internalErrorBody('Failed to save the workout'), { status: 500 });
  }
}
