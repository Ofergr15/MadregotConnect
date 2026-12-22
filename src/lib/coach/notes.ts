import type { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { callerMaySeePain } from '@/lib/feedback/pain-server';
import { isAdminCaller } from '@/lib/auth/require-admin';

type Db = ReturnType<typeof createServerClient>;

/**
 * Coach notes per athlete (task 190, migration 353). The table is read by
 * /api/coach/athlete/{id}/notes and nothing else (coachNotesPrivacy.test.ts).
 *
 * Who reads a note (owner decision E1, 19.12, CLAUDE.md "Recorded exposure change 19.12"):
 * its author coach, the athlete it is about (read-only) and managers (admin / super user).
 * Nobody else: not another coach, not other staff, not a teammate.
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

/**
 * Which notes about `athleteId` this caller may READ (E1, 19.12):
 *  - 'athlete': the runner it is about — every live note, read-only (checked first, so a
 *    manager or coach reading about themselves is read-only too);
 *  - 'all': a manager — `isAdminCaller` (super user or the `admin` role);
 *  - 'own': other scoped staff (mayUseNotes) — only the notes they authored themselves;
 *  - null: everyone else (teammates, out-of-scope staff) → 403 before any read.
 */
export type NoteReadScope = 'athlete' | 'all' | 'own';
export async function noteReadScope(db: Db, caller: VerifiedCaller, athleteId: string): Promise<NoteReadScope | null> {
  if (caller.athleteId && caller.athleteId === athleteId) return 'athlete';
  if (isAdminCaller(caller)) return 'all';
  if (caller.athleteId && (await mayUseNotes(db, caller, athleteId))) return 'own';
  return null;
}

/** May a caller with `scope` read this one note? 'own' = its author only. */
export function mayReadNote(scope: NoteReadScope | null, caller: VerifiedCaller, note: { author_id: string | null }): boolean {
  if (scope === 'athlete' || scope === 'all') return true;
  return scope === 'own' && !!caller.athleteId && note.author_id === caller.athleteId;
}

/** Edit / delete: the author, or an admin / the super user. */
export function mayEditNote(caller: VerifiedCaller, note: { author_id: string | null }): boolean {
  const roles = caller.roles ?? [caller.role];
  if (caller.isSuperUser || roles.includes('admin')) return true;
  return !!caller.athleteId && note.author_id === caller.athleteId;
}

export interface NoteRow { id: string; athlete_id: string; author_id: string | null; body: string; created_at: string; edited_at: string | null }

/** `readOnly` (the athlete reading about themselves) forces canEdit off. */
export function shapeNote(r: NoteRow, names: Map<string, string>, caller: VerifiedCaller, readOnly = false) {
  return {
    id: r.id, athleteId: r.athlete_id, body: r.body, createdAt: r.created_at, editedAt: r.edited_at,
    authorId: r.author_id, authorName: r.author_id ? names.get(r.author_id) ?? null : null,
    canEdit: !readOnly && mayEditNote(caller, r),
  };
}
