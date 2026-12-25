import type { createServerClient } from '@/lib/supabase/server';
import { loadTestBasis } from './coach-tools-server';

/**
 * Are the paces of this trainee's week their own? A band, a personal offset, or a test that prices workouts (C-09: a
 * trainee with only a test got pace alerts on the first send, and lost them when the week was sent again).
 * Throws when the test could not be read and nothing else answers.
 */
export async function hasOwnPaces(
  supabase: ReturnType<typeof createServerClient>,
  pair: { athleteId: string; academyBandId: string | null; academyPaceOffsetSec: number | null },
): Promise<boolean> {
  if (pair.academyBandId !== null || pair.academyPaceOffsetSec !== null) return true;
  return !!(await loadTestBasis(supabase, [pair.athleteId], { orThrow: true }))[pair.athleteId];
}
