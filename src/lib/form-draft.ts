/**
 * What was typed in an open sign-up form, kept for this tab only (sessionStorage), so a reload or the phone's back does
 * not empty it. The caller leaves out what must not be kept (medical answers) and clears it once the form is sent.
 */
export function readDraft<T>(key: string): T | null {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(key) || 'null');
    return v && typeof v === 'object' ? (v as T) : null;
  } catch { return null; }
}

/** Nothing typed yet writes nothing: the first render must not wipe the draft it is about to read. */
export function saveDraft(key: string, draft: Record<string, unknown>, typed: unknown[]): void {
  if (!typed.some((v) => (typeof v === 'string' ? v.trim() : v))) return;
  try { sessionStorage.setItem(key, JSON.stringify(draft)); } catch { /* private mode: nothing is kept */ }
}

export function clearDraft(...keys: string[]): void {
  try { keys.forEach((k) => sessionStorage.removeItem(k)); } catch { /* nothing was kept */ }
}

export const JOIN_DRAFT_KEY = 'join-draft';
/** One draft for each invitation: what one person typed is never put into another's personal link. */
export const academyDraftKey = (token: string | null) => `academy-register-draft:${token ?? ''}`;

/** The health answers, the body's numbers, and the two free texts where somebody may write about an injury. */
const MEDICAL = ['medicalHistory', 'medicalDetails', 'stillHealthy', 'weight', 'height', 'runningHistory', 'achievements'];
export function withoutMedical(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([k]) => !MEDICAL.includes(k)));
}
