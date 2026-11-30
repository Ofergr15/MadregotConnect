import type { SupabaseClient } from '@supabase/supabase-js';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { callerMaySeePain } from '@/lib/feedback/pain-server';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

/**
 * Private coach notes per athlete (task 190, migration 353). Staff-only, and the table is
 * read by /api/coach/athlete/{id}/notes and nothing else (coachNotesPrivacy.test.ts).
 */

export const NOTE_MAX = 2000;
export const NOTE_COLUMNS = 'id, athlete_id, author_id, body, created_at, edited_at';

export function cleanNoteBody(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  return t ? t.slice(0, NOTE_MAX) : null;
}

/**
 * Who may read and write a runner's notes: scoped staff — the same scope as their pain
 * reports (admins and club coaches for club runners; the academy manager and the runner's
 * own academy coaches for trainees). Never the runner themselves, even when staff.
 */
export async function mayUseNotes(db: Db, caller: VerifiedCaller, athleteId: string): Promise<boolean> {
  if (caller.athleteId === athleteId) return false;
  return (await callerMaySeePain(db, caller, athleteId)) === 'staff';
}

/** Edit / delete: the author, or an admin / the super user. */
export function mayEditNote(caller: VerifiedCaller, note: { author_id: string | null }): boolean {
  const roles = caller.roles ?? [caller.role];
  if (caller.isSuperUser || roles.includes('admin')) return true;
  return !!caller.athleteId && note.author_id === caller.athleteId;
}

export interface NoteRow { id: string; athlete_id: string; author_id: string | null; body: string; created_at: string; edited_at: string | null }

export function shapeNote(r: NoteRow, names: Map<string, string>, caller: VerifiedCaller) {
  return {
    id: r.id, athleteId: r.athlete_id, body: r.body, createdAt: r.created_at, editedAt: r.edited_at,
    authorId: r.author_id, authorName: r.author_id ? names.get(r.author_id) ?? null : null,
    canEdit: mayEditNote(caller, r),
  };
}
