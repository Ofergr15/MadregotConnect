import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { internalErrorBody } from '@/lib/api-error';
import { isLibraryType, LIBRARY_TYPES, libraryItem, librarySwitchOn, readWorkoutLibrary, workoutLibraryOn } from '@/lib/workouts/library';
import { bookWorkout, saveToBook, updateInBook, type BookUpdate, type Replaced } from '@/lib/workouts/library-save';
import { hasName } from '@/lib/workouts/book-duplicates';
import { changeInBook, saveNewToBook, type Change, type NewSave } from '@/lib/workouts/book-save-new';
import { MOST_BOOK_ROWS, isReplacedBy, readBook, replacing } from '@/lib/workouts/library-history';
import { mayWriteClubPlan } from '@/lib/auth/roles';
import { israelToday } from '@/lib/utils';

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
//
// Item 144, with the switch `workout_book_history` too: ?history=1 (and q, minPace, maxPace in seconds per km, limit to 1000)
//   -> { available: true, items: BookItem[], more, book: { history: 'ready' | 'failed', copy: boolean, update: boolean } }
// The published club weeks of the last year joined with the library, each workout once (lib/workouts/library-history.ts). With the switch
// off the parameter is not read, and there is no `book` in the answer.
// With `workout_book_tidy` too, that list is in order (lib/workouts/book-tidy.ts): a name and a kind by the main part, and one place for the
// same workout under several days' names. Same shape, same ids; nothing is written.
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
  const whole = sp.get('history') === '1' && (await librarySwitchOn(db, 'workout_book_history', caller.athleteId));
  const most = whole ? MOST_BOOK_ROWS : MAX_LIMIT;
  if (limitRaw != null && !(Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= most)) {
    return bad(`limit must be an integer 1–${most}`);
  }

  try {
    if (whole) {
      const minPace = num('minPace');
      const maxPace = num('maxPace');
      if ([minPace, maxPace].some((p) => p != null && !(p >= 0))) return bad('minPace / maxPace must be seconds per km');
      const text = (sp.get('q') ?? '').trim();
      // MAX_LIMIT is the most an app may ask of a server without the history, so here it says "everything".
      const asked = limitRaw == null || limitRaw === MAX_LIMIT ? MOST_BOOK_ROWS : limitRaw;
      if (text.length > 100) return bad('q must be at most 100 letters');
      const copy = await librarySwitchOn(db, 'workout_library_save', caller.athleteId);
      const update = copy && mayWriteClubPlan(caller);
      const read = await readBook(
        db,
        { type: type && isLibraryType(type) ? type : null, minKm, maxKm, group, text, minPace, maxPace, limit: asked },
        (by) => update || (copy && by === caller.athleteId),
        undefined,
        { tidy: await librarySwitchOn(db, 'workout_book_tidy', caller.athleteId) },
      );
      return NextResponse.json({ ...read, book: { ...read.book, copy, update } });
    }
    const read = await readWorkoutLibrary(db, {
      type: type && isLibraryType(type) ? type : null,
      minKm, maxKm, group,
      limit: limitRaw ?? DEFAULT_LIMIT,
    });
    return NextResponse.json(read);
  } catch (err) {
    console.error('[workouts/library] failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to load the workout library'), { status: 500 });
  }
}

/** The answers POST and PATCH share. */
function answered(done: BookUpdate): NextResponse {
  const no = (status: number, code: string, error: string, more = {}) => NextResponse.json({ error, code, ...more }, { status });
  switch (done.outcome) {
    case 'saved': return NextResponse.json({ saved: true, item: done.item });
    case 'already': return NextResponse.json({ saved: false, already: true });
    case 'same_name': return no(409, 'same_name', 'A workout with this name is in the library', { items: done.items });
    case 'changed': return no(409, 'changed', 'The workout was changed meanwhile');
    case 'refused': return no(403, 'not_yours', 'This workout cannot be updated');
    case 'gone': return no(404, 'gone', 'The workout is not in the library');
    case 'not_ready': return no(503, 'not_ready', 'The library is not ready');
  }
}

/** The same with `workout_book_no_duplicates`. */
function answeredOnce(made: NewSave | Change, status: number): NextResponse {
  switch (made.outcome) {
    case 'saved': return NextResponse.json({ saved: true, item: made.item, ...(made.checked === null ? {} : { duplicatesChecked: made.checked }) }, { status });
    case 'already_in_book': return NextResponse.json({ error: 'This workout is in the library', code: 'already_in_book', existing: made.existing }, { status: 409 });
    case 'name_taken': return NextResponse.json({ error: 'Another workout has this name', code: 'name_taken', existing: made.existing }, { status: 409 });
    default: return answered(made);
  }
}

// POST /api/workouts/library { workout, keepNotes?: boolean, sameName?: boolean, group?: 1|2|3, replaces?: id }
//   -> 201 { saved: true, item } | 200 { saved: false, already: true } | 409 { code: 'same_name', items }
//
// One workout into the library by a person's own tap, before (or without) its week being published. The gate of GET, and the
// switch `workout_library_save` too. The description and the notes stay out unless `keepNotes` is true. Nothing that is there is
// changed: the same workout again is `already`, and another one under the same name is saved only with `sameName: true`.
//
// Item 144, with `workout_book_history`; without it these two are refused, never dropped:
//   group — the paces are of this pack only. Dropped, one pack's pace would be kept as everybody's.
//   replaces — the id (of GET ?history=1) of a week's workout whose place in the book this one takes. Admins and club coaches. The week
//   and its row are not touched.
//
// Item 159, with the switch `workout_book_no_duplicates` for the caller: also { saveAnyway?: boolean }, and `sameName` is not read.
//   -> 201 { saved: true, item, duplicatesChecked } | 400 name_missing | 409 already_in_book { existing: { id, name } } | 409 name_taken { existing }
//   The same steps and paces under any name are already_in_book, and nothing is saved; `saveAnyway` saves them under a name that is free.
//   duplicatesChecked false = the book was not (all) read, so there may be such a workout.
export async function POST(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  const open = (await workoutLibraryOn(db, caller.athleteId)) && (await librarySwitchOn(db, 'workout_library_save', caller.athleteId));
  if (!open) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });

  const body = await request.json().catch(() => null) as { workout?: unknown; keepNotes?: unknown; sameName?: unknown; saveAnyway?: unknown; group?: unknown; replaces?: unknown } | null;
  const guarded = await librarySwitchOn(db, 'workout_book_no_duplicates', caller.athleteId);
  if (guarded && body?.workout && typeof body.workout === 'object' && !hasName((body.workout as { name?: unknown }).name)) {
    return NextResponse.json({ error: 'A workout needs a name', code: 'name_missing' }, { status: 400 });
  }
  const workout = bookWorkout(body?.workout, body?.keepNotes === true);
  if (!workout) return NextResponse.json({ error: 'workout must have a name and steps', code: 'bad_request' }, { status: 400 });
  const whole = await librarySwitchOn(db, 'workout_book_history', caller.athleteId);
  const group = body?.group == null ? null : Number(body.group);
  const old = body?.replaces == null ? null : String(body.replaces);
  if ((group !== null && ![1, 2, 3].includes(group)) || (!whole && (group !== null || old !== null))) {
    return NextResponse.json({ error: 'group must be 1, 2 or 3', code: 'bad_request' }, { status: 400 });
  }
  if (old !== null && !(mayWriteClubPlan(caller) && caller.athleteId)) return answered({ outcome: 'refused' });

  try {
    let replaces: Replaced | null = null;
    if (old !== null) {
      const today = israelToday();
      const read = await readBook(db, {}, () => true, today);
      const item = read.items.find((i) => i.id === old);
      // A workout that was saved by hand is written over with PATCH.
      if (!item || item.version) return answered({ outcome: 'changed' });
      // One pack's paces cannot stand in for another pack's, or for everybody's.
      if (group !== null && item.group !== group) {
        return NextResponse.json({ error: 'group must be the pack of the workout that is replaced', code: 'bad_request' }, { status: 400 });
      }
      replaces = replacing(item, group, today);
    }
    if (guarded) {
      return answeredOnce(await saveNewToBook(
        db, workout, { group, by: whole ? caller.athleteId : null, replaces }, { saveAnyway: body?.saveAnyway === true, history: whole },
      ), 201);
    }
    const done = await saveToBook(
      db, workout, body?.sameName === true, { group, by: whole ? caller.athleteId : null, replaces },
      (r) => replaces !== null && isReplacedBy(libraryItem(r), replaces.key),
    );
    if (done.outcome === 'saved') return NextResponse.json({ saved: true, item: done.item }, { status: 201 });
    return answered(done);
  } catch (err) {
    console.error('[workouts/library] save failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to save the workout'), { status: 500 });
  }
}

// PATCH /api/workouts/library { id, version, workout, keepNotes?: boolean, sameName?: boolean }   (item 144)
//   -> 200 { saved: true, item } | { saved: false, already: true } | 409 same_name | 409 changed | 403 not_yours | 404 gone
//
// A new version of a workout that was saved by hand. `id` and `version` as GET ?history=1 gave them. No week is touched: a week has its own
// copy of its workouts.
//
// Item 159, with `workout_book_no_duplicates`: also { saveAnyway?: boolean }, `sameName` is not read, and the answers of POST: name_missing,
// already_in_book, name_taken, duplicatesChecked. The workout is not compared with itself, and only what is new is asked: the steps, the name.
export async function PATCH(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  const db = createServerClient();
  const on = (key: 'workout_library_save' | 'workout_book_history') => librarySwitchOn(db, key, caller.athleteId);
  const open = (await workoutLibraryOn(db, caller.athleteId)) && (await on('workout_library_save')) && (await on('workout_book_history'));
  if (!open) return NextResponse.json({ error: 'Not found', code: 'not_found' }, { status: 404 });

  const body = await request.json().catch(() => null) as { id?: unknown; version?: unknown; workout?: unknown; keepNotes?: unknown; sameName?: unknown; saveAnyway?: unknown } | null;
  const guarded = await librarySwitchOn(db, 'workout_book_no_duplicates', caller.athleteId);
  if (guarded && body?.workout && typeof body.workout === 'object' && !hasName((body.workout as { name?: unknown }).name)) {
    return NextResponse.json({ error: 'A workout needs a name', code: 'name_missing' }, { status: 400 });
  }
  const id = typeof body?.id === 'string' && /^[0-9a-f-]{36}$/i.test(body.id) ? body.id : null;
  const version = typeof body?.version === 'string' ? body.version : '';
  const workout = bookWorkout(body?.workout, body?.keepNotes === true);
  if (!id || !version || !workout) {
    return NextResponse.json({ error: 'id, version and a workout with a name and steps are required', code: 'bad_request' }, { status: 400 });
  }
  try {
    const who = { by: caller.athleteId ?? null, mayAll: mayWriteClubPlan(caller) };
    if (guarded) return answeredOnce(await changeInBook(db, id, version, workout, who, { saveAnyway: body?.saveAnyway === true }), 200);
    return answered(await updateInBook(db, id, version, workout, { ...who, sameNameOk: body?.sameName === true }));
  } catch (err) {
    console.error('[workouts/library] update failed:', errorCode(err));
    return NextResponse.json(internalErrorBody('Failed to save the workout'), { status: 500 });
  }
}
