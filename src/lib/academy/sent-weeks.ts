import type { ParsedWorkout } from '@/lib/ai/types';
import { canonical, workoutContent } from '@/lib/plan-builder/workout-content';
import { isOptionalWorkout } from '@/lib/plans/normalize-plan';

/**
 * WHO ALREADY GOT THIS VERY WEEK FROM THIS BOARD, so a second press after a send that reached only some of them does not put it on
 * their watch again, with another message. Kept by the page and gone with it. Whatever is not certain is sent, as before.
 */
export interface SentWeek { content: string; planId: string; weekVersion: string }

/** What one person gets: their workouts after pricing, and whether the watch may alert on the paces. Not what the save adds. */
export const sentContent = (workouts: ParsedWorkout[], paceAlerts: boolean): string => canonical({
  paceAlerts,
  workouts: workouts.map((w) => canonical({ day: w.dayOfWeek, ...workoutContent(w), optional: isOptionalWorkout(w), important: w.important ?? null })).sort(),
});

/** In an answer of "success": something of the week did not go, stayed beside it, or was not said. */
const NOT_ALL = ['nothingSent', 'behind', 'notRemoved', 'oldStays', 'ranUnclear', 'unclearDays', 'heldKeys', 'messageLost', 'code'] as const;
export const tookAll = (results: Array<Record<string, unknown>>): boolean => results.length > 0
  && results.every((r) => r.status === 'success' && NOT_ALL.every((k) => { const v = r[k]; return Array.isArray(v) ? !v.length : !v; }));

/**
 * Is the stored week still the one that was sent? `answer`: GET /api/plans for this person and week. Changed by somebody else, taken
 * back, written anew, not marked as sent, or not read = no.
 */
export function stillThere(sent: SentWeek, answer: { plans?: Array<{ id?: string; status?: string; weekVersion?: string }> } | null): boolean {
  const row = answer?.plans?.[0];
  return !!row && row.id === sent.planId && row.status === 'pushed' && row.weekVersion === sent.weekVersion;
}
