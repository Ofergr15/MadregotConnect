import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import {
  hasAbsolutePaces,
  isLibraryKind,
  isLibraryScope,
  type LibraryEntry,
  type LibraryStep,
} from '@/lib/academy/library';
import { isAcademyManager } from '@/lib/academy/pairing-server';
import { shelvesSeenBy } from '@/lib/academy/book-shelves';
import { changeGuarded, hasName, saveGuarded, type Existing, type GuardedChange } from '@/lib/workouts/book-duplicates';
import { librarySwitchOn, stable } from '@/lib/workouts/library';
import { tidyShelf } from '@/lib/workouts/book-tidy';

export const dynamic = 'force-dynamic';

/**
 * The workout book (ספר האימונים).
 *
 *   GET    /api/academy/library            → every entry this coach may see
 *   POST   /api/academy/library            → write one
 *   PATCH  /api/academy/library            → edit, duplicate, archive, record a push, or ❤
 *
 * STAFF ONLY, all of it. The book is the coach's writing tool; a trainee sees the workouts
 * that were pushed to them, never the shelf they came from.
 *
 * ── Who may write to the canon ────────────────────────────────────────────────
 *
 * Ofer's own open question 8 is "ספר האימונים — שלך או של האקדמיה?", i.e. may a mentor
 * write a workout into the book or does writing stay with him. The two shelves make that a
 * PERMISSION rather than a schema decision, and the permission is right here in one
 * constant: a coach writes freely to their own shelf, and `academy` — the canon every
 * mentor pushes from — takes a manager. That is the answer that needs no decision to be
 * safe, because it is the only one where a wrong guess costs nobody anything: a mentor who
 * turns out to be trusted with the canon gains it by a one-word change, while the reverse
 * mistake means a mentor's first draft is what the whole academy pushed last week.
 *
 * Reading the canon is open to all staff. It has to be — a shelf nobody can push from is
 * not a book.
 */

/**
 * The columns, mapped once so the pure lib never sees snake_case.
 *
 * `athletes!owner_id`, not a bare `athletes`: migration 137's favourites table joins
 * athletes to this one a second way (many-to-many), and PostgREST refuses an ambiguous
 * embed outright (PGRST201) — the whole book would 500 the moment 137 was pasted. The hint
 * names the author's foreign key by its column, which holds with or without 137.
 */
const COLUMNS_BASE =
  'id, scope, owner_id, name, kind, notes, steps, use_count, last_used_at, created_at, athletes!owner_id(name)';
/** Plus migration 159's "the type is still a guess" (the history fill), when it is pasted. */
const COLUMNS = `${COLUMNS_BASE}, kind_confirmed`;

/**
 * Run a select with migration 159's column, and again without it if the column is not
 * there yet — every entry then reads as classified, which is what it was before 159.
 */
async function withKindColumn<T>(run: (columns: string) => PromiseLike<{ data: T; error: any }>): Promise<{ data: T; error: any }> {
  const first = await run(COLUMNS);
  if (first.error && isMissingColumn(first.error, 'kind_confirmed')) return run(COLUMNS_BASE);
  return first;
}

function toEntry(row: any): LibraryEntry {
  return {
    id: String(row.id),
    // An unrecognised value reads as the coach's own shelf, never as the canon: the failure
    // direction that matters is a private draft appearing in the academy's book.
    scope: row.scope === 'academy' ? 'academy' : 'mine',
    ownerId: row.owner_id ? String(row.owner_id) : '',
    ownerName: row.athletes?.name ?? null,
    name: String(row.name || ''),
    kind: isLibraryKind(row.kind) ? row.kind : 'easy',
    notes: row.notes ?? null,
    steps: Array.isArray(row.steps) ? (row.steps as LibraryStep[]) : [],
    useCount: Number(row.use_count || 0),
    lastUsedAt: row.last_used_at ?? null,
    createdAt: String(row.created_at || ''),
    ...(row.kind_confirmed === false ? { kindConfirmed: false } : {}),
  };
}

type Written = { data: Record<string, unknown> | null; error: { code?: string; message?: string } | null };

/** The two refusals of item 159. `existing` null = the shelf's own one-name rule, and whose name it is stays unsaid. */
const inBook = (existing: Existing) =>
  NextResponse.json({ error: 'This workout is in the book', code: 'already_in_book', existing }, { status: 409 });
const nameTaken = (existing: Existing | null) => (existing
  ? NextResponse.json({ error: 'Another workout has this name', code: 'name_taken', existing }, { status: 409 })
  : NextResponse.json({ error: 'A workout by that name is already on this shelf', code: 'name_taken', existing: null }, { status: 409 }));

/** What an edit is made over: what the coach reads and writes. A push that is counted is no edit. */
const contentOf = (e: Pick<LibraryEntry, 'name' | 'kind' | 'notes' | 'steps'>) => stable([e.name, e.kind, e.notes || null, e.steps]);
const changedMeanwhile = (row: unknown) => NextResponse.json({ error: 'The workout was changed meanwhile', code: 'conflict', entry: toEntry(row) }, { status: 409 });

/** Migration 109 is pasted in by hand, so every handler has to survive its absence. */
const NOT_SET_UP = { entries: [], tableMissing: true };

/**
 * The steps a write may store, or a reason to refuse.
 *
 * `hasAbsolutePaces` is the invariant the whole feature rests on and cannot be a CHECK
 * constraint — the steps are JSONB and the rule is about which keys are ABSENT inside them.
 * So it is enforced at the one place a step enters the table. An entry carrying 4:05/km is
 * not a slightly-wrong entry: it is the single-runner workout the book exists to stop
 * existing, and it fails silently, because it looks perfectly correct to whichever coach
 * happens to share that threshold.
 */
function validateSteps(steps: unknown): { steps: LibraryStep[] } | { error: string } {
  if (!Array.isArray(steps) || steps.length === 0) return { error: 'A workout needs at least one step' };
  const typed = steps as LibraryStep[];
  if (hasAbsolutePaces(typed)) {
    return { error: 'A library workout stores an intensity, not a pace' };
  }
  return { steps: typed };
}

export async function GET(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!(caller.isSuperUser || caller.isStaff)) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    const supabase = createServerClient();
    const { data, error } = await withKindColumn(columns => supabase
      .from('academy_workout_library')
      .select(columns)
      .is('archived_at', null)
      .order('use_count', { ascending: false }));

    if (error) {
      if (isMissingTable(error)) return NextResponse.json(NOT_SET_UP);
      return NextResponse.json({ error: 'Failed to read the library' }, { status: 500 });
    }

    // The canon, plus this coach's own shelf. Filtered here and not in the query because
    // `scope = 'academy' OR owner_id = me` in PostgREST's `.or()` is a string the next
    // reader has to decode, and the book is 34 rows.
    const entries = (data || [])
      .map(toEntry)
      .filter(e => e.scope === 'academy' || (caller.athleteId && e.ownerId === caller.athleteId));

    // Who is reading, in the two terms the screen needs: a manager gets the shelf picker in
    // the editor, and everyone else must not be offered a choice that would 403 on save. The
    // same two facts decide which rows get an עריכה button, and deriving them client-side
    // from the entry list is not possible — `scope: 'mine'` rows are already filtered to the
    // caller, so the list alone cannot say whether the canon rows are theirs to touch.
    // ❤ — this coach's favourites (migration 137). Absent table → the client keeps them on
    // the device instead, and says nothing: a favourite is a convenience, not data.
    let favourites: string[] = [];
    let favouritesStored = false;
    if (caller.athleteId) {
      try {
        const fav = await supabase
          .from('academy_library_favourites')
          .select('entry_id')
          .eq('athlete_id', caller.athleteId);
        if (!fav.error) {
          favouritesStored = true;
          favourites = (fav.data || []).map((r: any) => String(r.entry_id));
        }
      } catch {
        // The book loads without its hearts rather than not at all.
      }
    }

    // Beside each entry and never in its place: an edit is checked against the name and the type that are stored.
    const tidy = (await librarySwitchOn(supabase, 'workout_book_tidy', caller.athleteId)) ? tidyShelf(entries) : null;

    return NextResponse.json({
      entries: tidy ? entries.map(e => ({ ...e, tidy: tidy.get(e.id) })) : entries,
      favourites,
      favouritesStored,
      viewer: {
        athleteId: caller.athleteId ?? null,
        isManager: isAcademyManager(caller),
      },
    });
  } catch {
    return NextResponse.json({ error: 'Failed to read the library' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!(caller.isSuperUser || caller.isStaff)) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }
    // Not `caller.athleteId ?? null`: an entry with no author is an orphan on a shelf
    // nobody owns, and `owner_id` is what makes `scope: 'mine'` mean anything.
    if (!caller.athleteId) {
      return NextResponse.json({ error: 'Only a coach with an athlete record may write to the book' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const name = String(body?.name || '').trim();
    const supabase = createServerClient();
    // Item 159: a new workout is compared with the shelves this coach sees. See docs/native-contracts/workouts-library.md.
    const guarded = await librarySwitchOn(supabase, 'workout_book_no_duplicates', caller.athleteId);
    if (guarded && !hasName(name)) return NextResponse.json({ error: 'A workout needs a name', code: 'name_missing' }, { status: 400 });
    if (!name) return NextResponse.json({ error: 'A workout needs a name' }, { status: 400 });
    if (!isLibraryKind(body?.kind)) return NextResponse.json({ error: 'Unknown workout kind' }, { status: 400 });

    const scope = isLibraryScope(body?.scope) ? body.scope : 'mine';
    const isManager = isAcademyManager(caller);
    if (scope === 'academy' && !isManager) {
      return NextResponse.json({ error: 'Only a manager may write to the academy book' }, { status: 403 });
    }

    const checked = validateSteps(body?.steps);
    if ('error' in checked) return NextResponse.json({ error: checked.error }, { status: 400 });

    const row = {
      scope,
      owner_id: caller.athleteId,
      name,
      kind: body.kind,
      notes: String(body?.notes || '').trim() || null,
      steps: checked.steps,
    };
    const insert = (id?: string) => supabase
      .from('academy_workout_library')
      .insert(id ? ({ ...row, id } as typeof row) : row)
      .select(COLUMNS_BASE)
      .single();

    if (guarded) {
      const owner = caller.athleteId;
      const done = await saveGuarded<unknown>({ name, group: null, steps: checked.steps }, {
        shelf: scope === 'academy' ? 'academy' : `mine:${owner}`,
        saveAnyway: body?.saveAnyway === true,
        read: () => shelvesSeenBy(supabase, owner),
        insert: async id => insert(id),
      });
      if (done.outcome === 'saved') return NextResponse.json({ entry: toEntry(done.row), duplicatesChecked: done.checked });
      if (done.outcome === 'already_in_book') return inBook(done.existing);
      if (done.outcome === 'name_taken') return nameTaken(done.existing);
      if (done.outcome === 'conflict') return nameTaken(null);
      if (isMissingTable(done.error)) return NextResponse.json(NOT_SET_UP, { status: 503 });
      return NextResponse.json({ error: 'Failed to save the workout' }, { status: 500 });
    }

    const { data, error } = await insert();
    if (error) {
      if (isMissingTable(error)) return NextResponse.json(NOT_SET_UP, { status: 503 });
      // The unique index. Said in the coach's terms rather than as a constraint name: the
      // realistic cause is saving the same session twice, one tap apart.
      if (String((error as any).code) === '23505') {
        return NextResponse.json({ error: 'A workout by that name is already on this shelf' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Failed to save the workout' }, { status: 500 });
    }

    return NextResponse.json({ entry: toEntry(data) });
  } catch {
    return NextResponse.json({ error: 'Failed to save the workout' }, { status: 500 });
  }
}

/**
 * Edit, archive, or record that an entry was pushed.
 *
 *   { id, action: 'edit', name?, kind?, notes?, steps?, saveAnyway? }   → saveAnyway: item 159, as in POST
 *       and was? = { name, kind, notes, steps } as GET gave them: when somebody changed the workout since, nothing is written → 409
 *       { code: 'conflict', entry } with the workout as it is now. Not sent = written over whatever stands there, as before.
 *   { id, action: 'classify', kind }   → the history fill's guessed type, chosen (migration 159)
 *   { id, action: 'archive' }
 *   { id, action: 'used', trainees: 6 }
 *
 * `used` is a counter bump and not an edit, which is why it is the one action a coach may
 * perform on an entry they do not own: pushing from the canon is exactly what the canon is
 * for, and the count is what keeps the book ordered by what the academy actually runs.
 */
export async function PATCH(request: Request) {
  try {
    const { denied, caller } = await resolveVerifiedCaller(request);
    if (denied) return denied;
    if (!(caller.isSuperUser || caller.isStaff)) {
      return NextResponse.json({ error: 'Staff access required' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const id = String(body?.id || '');
    const action = String(body?.action || 'edit');
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

    const supabase = createServerClient();
    const { data: existing, error: readError } = await supabase
      .from('academy_workout_library')
      .select('id, scope, owner_id, use_count')
      .eq('id', id)
      .is('archived_at', null)
      .maybeSingle();

    if (readError) {
      if (isMissingTable(readError)) return NextResponse.json(NOT_SET_UP, { status: 503 });
      return NextResponse.json({ error: 'Failed to read the workout' }, { status: 500 });
    }
    if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const isManager = isAcademyManager(caller);
    const isOwn = !!caller.athleteId && existing.owner_id === caller.athleteId;

    if (action === 'used') {
      // Clamped and capped: this is a client-supplied number that only ever goes up, and
      // the academy is 25 people. A bad or absent value counts as one push rather than
      // rejecting — the push already happened, and refusing to record it would leave the
      // book's ordering quietly wrong.
      const trainees = Number(body?.trainees);
      const add = Number.isFinite(trainees) ? Math.min(100, Math.max(1, Math.round(trainees))) : 1;
      const { error } = await supabase
        .from('academy_workout_library')
        .update({
          use_count: Number(existing.use_count || 0) + add,
          last_used_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', id);
      if (error) return NextResponse.json({ error: 'Failed to record the push' }, { status: 500 });
      return NextResponse.json({ ok: true });
    }

    if (action === 'favourite') {
      // A coach's own mark on any entry they can see, canon included — like `used`, it
      // changes nothing about the entry itself.
      if (!caller.athleteId) return NextResponse.json({ error: 'No athlete record' }, { status: 403 });
      const on = body?.on !== false;
      const table = supabase.from('academy_library_favourites');
      const { error } = on
        ? await table.upsert({ athlete_id: caller.athleteId, entry_id: id }, { onConflict: 'athlete_id,entry_id' })
        : await table.delete().eq('athlete_id', caller.athleteId).eq('entry_id', id);
      if (error) {
        if (isMissingTable(error)) return NextResponse.json({ ok: false, stored: false });
        return NextResponse.json({ error: 'Failed to save the favourite' }, { status: 500 });
      }
      return NextResponse.json({ ok: true, stored: true });
    }

    // Everything below CHANGES the entry, so it needs the write permission the POST
    // handler documents: your own shelf, or the canon if you are a manager.
    const mayWrite = existing.scope === 'academy' ? isManager : isOwn || isManager;
    if (!mayWrite) {
      // 404 and not 403, matching the tests route: a coach must not learn from the
      // response that another coach's shelf holds an entry with this id.
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    if (action === 'archive') {
      const { error } = await supabase
        .from('academy_workout_library')
        .update({ archived_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', id);
      if (error) return NextResponse.json({ error: 'Failed to archive the workout' }, { status: 500 });
      return NextResponse.json({ ok: true });
    }

    if (action === 'classify') {
      // The history fill's entries carry only a guessed type (migration 159); choosing it is
      // the one thing that makes the entry show under a type chip.
      if (!isLibraryKind(body?.kind)) return NextResponse.json({ error: 'Unknown workout kind' }, { status: 400 });
      const { data, error } = await supabase
        .from('academy_workout_library')
        .update({ kind: body.kind, kind_confirmed: true, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select(COLUMNS)
        .single();
      if (error) {
        if (isMissingColumn(error, 'kind_confirmed')) return NextResponse.json({ error: 'migration 159 needed', needsMigration: 159 }, { status: 409 });
        return NextResponse.json({ error: 'Failed to save the type' }, { status: 500 });
      }
      return NextResponse.json({ entry: toEntry(data) });
    }

    if (action !== 'edit') return NextResponse.json({ error: 'Unknown action' }, { status: 400 });

    const guarded = await librarySwitchOn(supabase, 'workout_book_no_duplicates', caller.athleteId ?? null);
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (body?.name !== undefined) {
      const name = String(body.name || '').trim();
      if (guarded && !hasName(name)) return NextResponse.json({ error: 'A workout needs a name', code: 'name_missing' }, { status: 400 });
      if (!name) return NextResponse.json({ error: 'A workout needs a name' }, { status: 400 });
      patch.name = name;
    }
    if (body?.kind !== undefined) {
      if (!isLibraryKind(body.kind)) return NextResponse.json({ error: 'Unknown workout kind' }, { status: 400 });
      patch.kind = body.kind;
      // A type set in the editor is a chosen type.
      patch.kind_confirmed = true;
    }
    if (body?.notes !== undefined) patch.notes = String(body.notes || '').trim() || null;
    if (body?.steps !== undefined) {
      const checked = validateSteps(body.steps);
      if ('error' in checked) return NextResponse.json({ error: checked.error }, { status: 400 });
      patch.steps = checked.steps;
    }

    const was = body?.was;
    if (was !== undefined && !(was && typeof was === 'object' && Array.isArray(was.steps))) {
      return NextResponse.json({ error: 'was must be the workout as it was read', code: 'bad_request' }, { status: 400 });
    }
    /** The entry as it stands, when somebody changed it since the coach read it. */
    let newer: unknown = null;
    const write = async (): Promise<Written> => {
      if (was === undefined) return writeOver();
      const read = contentOf({ name: String(was.name ?? ''), kind: was.kind, notes: was.notes ?? null, steps: was.steps });
      let now: Written = { data: null, error: null };
      for (let i = 0; i < 4; i++) {
        now = await withKindColumn<Written['data']>(columns => supabase.from('academy_workout_library').select(`${columns}, updated_at`).eq('id', id).is('archived_at', null).maybeSingle() as never);
        if (now.error || !now.data) return now.error ? now : { data: null, error: { message: 'the workout is not there any more' } };
        if (contentOf(toEntry(now.data)) !== read) break;
        // Written only over the very row that was compared. None = it was changed, or a push was counted, in between: it is looked at again.
        const done = await writeOver(String(now.data.updated_at));
        if (done.error || done.data) return done;
      }
      newer = now.data;
      return { data: null, error: { message: 'changed meanwhile' } };
    };
    const writeOver = async (stamp?: string): Promise<Written> => {
      const over = (columns: string) => {
        const q = supabase.from('academy_workout_library').update(patch).eq('id', id);
        return (stamp === undefined ? q.select(columns).single() : q.eq('updated_at', stamp).select(columns).maybeSingle()) as unknown as Promise<Written>;
      };
      const first = await over(COLUMNS);
      if (!first.error || !isMissingColumn(first.error, 'kind_confirmed')) return first;
      delete patch.kind_confirmed;
      return over(COLUMNS_BASE);
    };

    if (guarded && (patch.name !== undefined || patch.steps !== undefined)) {
      const held = await supabase.from('academy_workout_library').select('name, steps').eq('id', id).maybeSingle();
      const now = held.error ? null : held.data;
      const next = { name: String(patch.name ?? now?.name ?? ''), steps: patch.steps ?? now?.steps };
      // An entry on another coach's own shelf is compared with the academy's alone: the writer's own shelf is not where it stands.
      const owner = existing.scope === 'academy' || isOwn ? caller.athleteId ?? null : null;
      // The entry itself was not read: nothing to compare with, and the edit is still saved.
      const unread = async (): Promise<GuardedChange<Record<string, unknown>>> => {
        const { data, error } = await write();
        if (!error) return { outcome: 'saved', row: data, checked: false };
        return error.code === '23505' ? { outcome: 'conflict' } : { outcome: 'error', error };
      };
      const done = now
        ? await changeGuarded<Record<string, unknown>>({ id, name: String(now.name || ''), group: null, steps: now.steps }, next, {
          saveAnyway: body?.saveAnyway === true, read: () => shelvesSeenBy(supabase, owner), write,
        })
        : await unread();
      if (newer) return changedMeanwhile(newer);
      if (done.outcome === 'already_in_book') return inBook(done.existing);
      if (done.outcome === 'name_taken') return nameTaken(done.existing);
      if (done.outcome === 'conflict') return nameTaken(null);
      if (done.outcome === 'error' || !done.row) return NextResponse.json({ error: 'Failed to save the workout', code: 'server-error' }, { status: 500 });
      return NextResponse.json({ entry: toEntry(done.row), ...(done.checked === null ? {} : { duplicatesChecked: done.checked }) });
    }

    const { data, error } = await write();
    if (newer) return changedMeanwhile(newer);
    if (error) {
      if (String((error as any).code) === '23505') {
        return NextResponse.json({ error: 'A workout by that name is already on this shelf' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Failed to save the workout' }, { status: 500 });
    }

    return NextResponse.json({ entry: toEntry(data) });
  } catch {
    return NextResponse.json({ error: 'Failed to save the workout' }, { status: 500 });
  }
}
