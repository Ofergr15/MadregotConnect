import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import { NOTE_COLUMNS, cleanNoteBody, mayUseNotes, noteReadScope, shapeNote, type NoteRow } from '@/lib/coach/notes';

export const dynamic = 'force-dynamic';

const LIMIT = 200;

/**
 * Private coach notes about one athlete (task 190, migration 353).
 *
 * GET  → { notes[] } newest first
 * POST { body } → the new note, authored by the verified caller
 *
 * GET (E1, 19.12, lib/coach/notes noteReadScope): the athlete themselves (every note,
 * read-only), a manager (admin / super user: every note), other scoped staff (only the notes
 * they authored). Anyone else — a teammate, out-of-scope staff — 403 before anything is read.
 * POST: scoped staff only (mayUseNotes), never the runner. Edit / delete: ./[noteId].
 * Before 353: GET `migrationPending`, POST 503.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await resolveVerifiedCaller(request);
  if (denied) return denied;
  const { id } = await params;
  const db = createServerClient();
  const scope = await noteReadScope(db, caller, id);
  if (!scope) return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
  let q = db.from('athlete_coach_notes').select(NOTE_COLUMNS).eq('athlete_id', id).is('deleted_at', null);
  if (scope === 'own') q = q.eq('author_id', caller.athleteId as string);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(LIMIT);
  if (error) {
    if (isMissingTable(error)) return NextResponse.json({ notes: [], migrationPending: true });
    return NextResponse.json({ error: 'Failed to load notes', code: 'internal' }, { status: 500 });
  }
  const rows = (data || []) as NoteRow[];
  const authorIds = [...new Set(rows.map((r) => r.author_id).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  if (authorIds.length) {
    const { data: ppl } = await db.from('athletes').select('id, name').in('id', authorIds);
    for (const a of (ppl || []) as Array<{ id: string; name: string | null }>) names.set(a.id, a.name || '');
  }
  const readOnly = scope === 'athlete';
  return NextResponse.json({ notes: rows.map((r) => shapeNote(r, names, caller, readOnly)), truncated: rows.length === LIMIT, readOnly });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as', code: 'view_as_read_only' }, { status: 403 });
  const { id } = await params;
  const db = createServerClient();
  if (!(await mayUseNotes(db, caller, id))) return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
  const b = (await request.json().catch(() => null)) as { body?: unknown } | null;
  const body = cleanNoteBody(b?.body);
  if (!body) return NextResponse.json({ error: 'body required', code: 'bad_request' }, { status: 400 });
  const { data, error } = await db.from('athlete_coach_notes')
    .insert({ athlete_id: id, author_id: caller.athleteId, body }).select(NOTE_COLUMNS).single();
  if (error) {
    if (isMissingTable(error)) return NextResponse.json({ error: 'notes table missing — migration 353 not applied', code: 'migration_pending' }, { status: 503 });
    return NextResponse.json({ error: 'Failed to save note', code: 'internal' }, { status: 500 });
  }
  return NextResponse.json({ note: shapeNote(data as NoteRow, new Map(), caller) }, { status: 201 });
}
