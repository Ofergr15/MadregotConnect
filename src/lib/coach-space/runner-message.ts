// The runner card's "message this runner" (web_coach_message): POST /api/coach/message
// { athleteId, text }. Pure half — the limit, the prefill choice and the request body — so
// the component stays a thin view. Mirrors native CoachSheetText.messagePrefill: pain first,
// then "not seen running", else an empty box.

/** The route's own limit (api/coach/message MAX_LEN). */
export const MESSAGE_MAX = 1000;

/** A run older than this many days (or none at all) prefills the "not seen running" line. */
export const QUIET_DAYS = 7;

export type MessagePrefill = 'pain' | 'quiet' | null;

export function messagePrefill(x: { recentPain: boolean; daysSinceRun: number | null }): MessagePrefill {
  if (x.recentPain) return 'pain';
  if (x.daysSinceRun === null || x.daysSinceRun > QUIET_DAYS) return 'quiet';
  return null;
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? '';
}

/** The body to send, or why not: an empty or over-long text never leaves the browser. */
export function messageBody(athleteId: string, text: string): { athleteId: string; text: string } | 'empty' | 'tooLong' {
  const t = text.trim();
  if (!t) return 'empty';
  if (t.length > MESSAGE_MAX) return 'tooLong';
  return { athleteId, text: t };
}
