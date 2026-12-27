import { createHash } from 'crypto';
import { canonical } from './workout-content';

/**
 * WHICH SAVE OF THE DRAFT A COACH IS LOOKING AT.
 *
 * Publish sends whatever draft stands at that moment, so a colleague's save between looking and
 * tapping went to the whole club unseen. The week and every save answer `draft.draftVersion`; a
 * client that sends it back with the publish gets that draft published, or a 409 `draft_changed`.
 *
 * `<row id>.<hash of the body>`. Each save keeps the hash in the row's `source.rev`, so the
 * publish can test it inside its own UPDATE (server.ts claimDraft). A draft saved before this has
 * none; its hash is read off the body, and any save since would have written one.
 */

interface DraftRow { id: string | null; body: unknown; source?: { rev?: string } | null }

export const bodyRev = (body: unknown): string => createHash('sha256').update(canonical(body)).digest('hex').slice(0, 24);

/** Null for a draft nobody has stored yet (a trainee week seeded from the club's). */
export function draftVersionOf(row: DraftRow | null | undefined): string | null {
  return row?.id ? `${row.id}.${row.source?.rev ?? bodyRev(row.body)}` : null;
}

export function withDraftVersion<T extends DraftRow>(row: T): T & { draftVersion: string | null } {
  return { ...row, draftVersion: draftVersionOf(row) };
}

/** The draft is not the one the coach was looking at: nothing was published or scheduled. */
export class DraftChanged extends Error { code = 'draft_changed' as const; }

export const DRAFT_CHANGED = {
  error: 'התוכנית השתנתה מאז שנפתחה, ולכן היא לא פורסמה. כדאי לפתוח אותה מחדש, לבדוק ולפרסם שוב.',
  code: 'draft_changed',
} as const;

/** The same, for a save over a draft that somebody saved since. */
export const DRAFT_NOT_SAVED = {
  error: 'התוכנית השתנתה מאז שנפתחה כאן, ולכן השמירה לא נכתבה. כדאי לפתוח אותה מחדש ולבדוק לפני ששומרים שוב.',
  code: 'draft_changed',
} as const;

/** What a page sends that opened on a week with no draft of its own. */
export const NO_DRAFT = 'none';

/** The same, for a draft that was to be deleted. */
export const DRAFT_NOT_DELETED = {
  error: 'הטיוטה השתנתה מאז שנפתחה, ולכן היא לא נמחקה. כדאי לפתוח את השבוע מחדש ולבדוק.',
  code: 'draft_changed',
} as const;

/** The draft was not deleted: a publish of it stopped half way, and the trainee has this week in front of them already. */
export class DraftIsOut extends Error { code = 'draft_is_out' as const; }

export const DRAFT_IS_OUT = {
  error: 'המתאמן כבר רואה את השבוע הזה, כי פרסום קודם שלו נעצר באמצע. הטיוטה לא נמחקה. כדאי לפרסם אותה שוב, ואם צריך אפשר אחר כך לבטל את הפרסום.',
  code: 'draft_is_out',
} as const;

/** `mayDeleteDraft: true` beside a trainee's stored draft that waits for no hour (DELETE weeks/:week/draft). Otherwise absent. */
export const mayDeleteDraft = (who: string | null, draft: { id: string | null; state?: string } | null | undefined) =>
  (who && draft?.id && draft.state === 'draft' ? { mayDeleteDraft: true as const } : {});
