import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { NOTE_COLUMNS, cleanNoteBody, mayEditNote, mayReadNote, mayUseNotes, noteReadScope, shapeNote, type NoteRow } from '@/lib/coach/notes';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string; noteId: string }> };

/**
 * GET one coach note (E1, 19.12): its author coach, the athlete it is about (read-only) or a
 * manager (admin / super user) → 200; any other coach or staff, a teammate → 403 with no
 * data; signed out → 401. A note of another athlete is 404 (only to a caller who may read
 * this athlete's notes at all).
 *
 * PATCH { body } / DELETE one coach note (task 190). Scoped staff, and then only the
 * note's author or an admin. DELETE is soft (deleted_at). A note of another athlete is 404.
 */
async function load(request: Request, ctx: Ctx) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return { res: denied } as const;
  if (caller.viewingAsBy) return { res: NextResponse.json({ error: 'read-only while viewing as', code: 'view_as_read_only' }, { status: 403 }) } as const;
  const { id, noteId } = await ctx.params;
  const db = createServerClient();
  if (!(await mayUseNotes(db, caller, id))) return { res: NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 }) } as const;
  const { data, error } = await db.from('athlete_coach_notes').select(NOTE_COLUMNS)
    .eq('id', noteId).eq('athlete_id', id).is('deleted_at', null).maybeSingle();
  if (error) {
    if (isMissingTable(error)) return { res: NextResponse.json({ error: 'notes table missing — migration 353 not applied', code: 'migration_pending' }, { status: 503 }) } as const;
    return { res: NextResponse.json({ error: 'Failed to load note', code: 'internal' }, { status: 500 }) } as const;
  }
  if (!data) return { res: NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 }) } as const;
  const note = data as NoteRow;
  if (!mayEditNote(caller, note)) return { res: NextResponse.json({ error: 'only the author or an admin', code: 'forbidden' }, { status: 403 }) } as const;
  return { res: null, db, caller, note } as const;
}

export async function GET(request: Request, ctx: Ctx) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const { id, noteId } = await ctx.params;
  const db = createServerClient();
  const scope = await noteReadScope(db, caller, id);
  if (!scope) return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
  // 'own' asks for the caller's own note only, so another author's body is never read; a
  // miss is then 403 (not 404), which also keeps whether that note exists to itself.
  let q = db.from('athlete_coach_notes').select(NOTE_COLUMNS).eq('id', noteId).eq('athlete_id', id).is('deleted_at', null);
  if (scope === 'own') q = q.eq('author_id', caller.athleteId as string);
  const { data, error } = await q.maybeSingle();
  if (error) {
    if (isMissingTable(error)) return NextResponse.json({ error: 'notes table missing — migration 353 not applied', code: 'migration_pending' }, { status: 503 });
    return NextResponse.json({ error: 'Failed to load note', code: 'internal' }, { status: 500 });
  }
  const note = data as NoteRow | null;
  if (!note) {
    if (scope === 'own') return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
    return NextResponse.json({ error: 'not found', code: 'not_found' }, { status: 404 });
  }
  if (!mayReadNote(scope, caller, note)) return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
  let authorName: string | null = null;
  if (note.author_id) {
    const { data: a } = await db.from('athletes').select('id, name').eq('id', note.author_id).maybeSingle();
    authorName = (a as { name?: string | null } | null)?.name || null;
  }
  const names = new Map<string, string>(note.author_id && authorName ? [[note.author_id, authorName]] : []);
  return NextResponse.json({ note: shapeNote(note, names, caller, scope === 'athlete'), readOnly: scope === 'athlete' });
}

export async function PATCH(request: Request, ctx: Ctx) {
  const l = await load(request, ctx);
  if (l.res) return l.res;
  const b = (await request.json().catch(() => null)) as { body?: unknown } | null;
  const body = cleanNoteBody(b?.body);
  if (!body) return NextResponse.json({ error: 'body required', code: 'bad_request' }, { status: 400 });
  const { data, error } = await l.db.from('athlete_coach_notes')
    .update({ body, edited_at: new Date().toISOString() }).eq('id', l.note.id).select(NOTE_COLUMNS).single();
  if (error) return NextResponse.json({ error: 'Failed to save note', code: 'internal' }, { status: 500 });
  return NextResponse.json({ note: shapeNote(data as NoteRow, new Map(), l.caller) });
}

export async function DELETE(request: Request, ctx: Ctx) {
  const l = await load(request, ctx);
  if (l.res) return l.res;
  const { error } = await l.db.from('athlete_coach_notes').update({ deleted_at: new Date().toISOString() }).eq('id', l.note.id);
  if (error) return NextResponse.json({ error: 'Failed to delete note', code: 'internal' }, { status: 500 });
  return NextResponse.json({ ok: true });
}
