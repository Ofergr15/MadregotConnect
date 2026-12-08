import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { NOTE_COLUMNS, cleanNoteBody, mayEditNote, mayUseNotes, shapeNote, type NoteRow } from '@/lib/coach/notes';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string; noteId: string }> };

/**
 * PATCH { body } / DELETE one private coach note (task 190). Scoped staff, and then only the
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
