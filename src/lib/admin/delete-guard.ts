import type { SupabaseClient } from '@supabase/supabase-js';
import { heldRoles } from '@/lib/auth/roles';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';

// What has to be true BEFORE a hard delete touches anything, the login first of all.

export interface DeleteTargetRow { role?: string | null; extra_roles?: unknown; is_super_user?: boolean | null }
export interface DeleteActor { athleteId?: string | null; isSuperUser?: boolean | null }

export const SELF_DELETE_HERE = 'אי אפשר למחוק מכאן את החשבון שלך. מחיקת החשבון שלך נמצאת בהגדרות.';
export const ADMIN_TARGET = 'אי אפשר למחוק חשבון של ניהול המועדון. קודם צריך להסיר את הרשאת הניהול.';

/** Pure: may this caller hard-delete this row? null = nothing here forbids it. Only a super user deletes an admin. */
export function deleteTargetRefusal(actor: DeleteActor, targetId: string, target: DeleteTargetRow | null): { error: string; code: 'yourself' | 'protected' } | null {
  if (actor.athleteId && actor.athleteId === targetId) return { error: SELF_DELETE_HERE, code: 'yourself' };
  const isAdmin = !!target && (target.is_super_user === true || heldRoles(target.role, target.extra_roles).includes('admin'));
  return isAdmin && !actor.isSuperUser ? { error: ADMIN_TARGET, code: 'protected' } : null;
}

/**
 * Foreign keys that make Postgres refuse to delete the row (no ON DELETE rule). `own` = the column that
 * makes the row the person's own: those go with them and block nothing.
 * src/__tests__/deleteGuard.test.ts reads every migration and fails when one is missing here.
 */
export const BLOCKING_REFS = {
  athletes: [{ table: 'practice_presence', column: 'marked_by', own: 'athlete_id', what: 'סימוני נוכחות של אחרים שנרשמו מהחשבון הזה' }],
  coaches: [{ table: 'run_photos', column: 'coach_id', own: null, what: 'תמונות ריצה ששייכות לחשבון המאמן' }],
} as const;

const INSTEAD = 'אפשר להסיר מהמועדון (הסרה רכה) במקום.';
export const COACH_RECORD = `אי אפשר למחוק חשבון שמקושר לרשומת מאמן. ${INSTEAD}`;
export const blockedMessage = (what: string, n?: number | null) => `אי אפשר למחוק: יש ${what}${n ? ` (${n})` : ''}. ${INSTEAD}`;

export type BlockCheck = { blocked: string | null; error?: undefined } | { blocked: null; error: string };

async function firstBlock(db: SupabaseClient, refs: ReadonlyArray<{ table: string; column: string; own: string | null; what: string }>, id: string): Promise<BlockCheck> {
  for (const ref of refs) {
    try {
      let q = db.from(ref.table).select('id', { count: 'exact' }).eq(ref.column, id);
      if (ref.own) q = q.neq(ref.own, id);
      const { data, count, error } = await q.limit(1);
      if (error) {
        if (isMissingTable(error) || isMissingColumn(error)) continue;
        return { blocked: null, error: `${ref.table}: ${error.message}` };
      }
      if ((data ?? []).length > 0) return { blocked: blockedMessage(ref.what, count) };
    } catch (err) {
      return { blocked: null, error: (err as Error)?.message || 'failed' };
    }
  }
  return { blocked: null };
}

/** What would make the database refuse to delete this athletes row. A failed read is an error, never "nothing". */
export const athleteDeleteBlock = (db: SupabaseClient, athleteId: string) => firstBlock(db, BLOCKING_REFS.athletes, athleteId);

/**
 * The same for a legacy `coaches` row, plus the one reference that would NOT refuse and is worse:
 * `athletes.coach_id` is ON DELETE CASCADE, so deleting a coach who owns a roster deletes the roster.
 */
export async function coachDeleteBlock(db: SupabaseClient, coachId: string, athleteId: string): Promise<BlockCheck> {
  try {
    const { data, count, error } = await db.from('athletes').select('id', { count: 'exact' }).eq('coach_id', coachId).neq('id', athleteId).limit(1);
    if (error) return { blocked: null, error: `athletes: ${error.message}` };
    if ((data ?? []).length > 0) return { blocked: blockedMessage('ספורטאים ששייכים לחשבון המאמן הזה', count) };
  } catch (err) {
    return { blocked: null, error: (err as Error)?.message || 'failed' };
  }
  return firstBlock(db, BLOCKING_REFS.coaches, coachId);
}

/** Postgres refused after all (a foreign key this code does not know): say it is a reference, not a crash. */
export const isReferenceError = (e: unknown) => (e as { code?: string } | null)?.code === '23503';
export const UNKNOWN_BLOCK = blockedMessage('רשומות אחרות שתלויות בחשבון הזה');
