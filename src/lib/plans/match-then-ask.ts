import type { createServerClient } from '@/lib/supabase/server';
import { isFeatureEnabled } from '@/lib/features/server';
import { withTimeout } from '@/lib/with-timeout';
import { matchAthleteActivities } from './match-athlete-activities';
import { errorCode } from '@/lib/errors/swallowed';

/** How long the question waits for the match. After it, it is asked as without the switch, and the sync goes on. */
export const MATCH_FIRST_MS = 10_000;

/** `question_after_match` for this runner. Not read = off. */
async function matchFirst(db: ReturnType<typeof createServerClient>, athleteId: string): Promise<boolean> {
  try {
    return await withTimeout(isFeatureEnabled('question_after_match', athleteId, db), 3_000, 'question_after_match');
  } catch {
    return false;
  }
}

/**
 * The end of a sync does two things with the runs it stored: it asks how the day's main workout was, and matches the runs to
 * the plan. `ask` runs its job after the match where the switch is on, and right away where it is off; `match` is one
 * match in either order, so the caller calls both where it always did. A match that fails or is slow is logged, and
 * stops neither the question nor the sync.
 */
export function matchAndAsk(db: ReturnType<typeof createServerClient>, athleteId: string) {
  let run: Promise<number> | null = null;
  const match = (limit?: number): Promise<number> => {
    run ??= (async () => {
      try {
        const job = matchAthleteActivities(db, athleteId);
        return (await (limit ? withTimeout(job, limit, 'match') : job)).matched;
      } catch (matchError) {
        // activity_plan_matches (migration 054) may not be applied; the sync itself must still succeed.
        console.warn(`Plan matching for ${athleteId} skipped:`, errorCode(matchError));
        return 0;
      }
    })();
    return run;
  };
  return {
    match: () => match(),
    ask: async (question: () => Promise<unknown>): Promise<void> => {
      if (await matchFirst(db, athleteId)) await match(MATCH_FIRST_MS);
      await question();
    },
  };
}
