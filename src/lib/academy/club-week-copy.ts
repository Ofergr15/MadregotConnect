import type { createServerClient } from '@/lib/supabase/server';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { u21Among } from './u21';

/** One more check before the club's week is copied to a trainee, asked by the week board and by the copy. Whole club, off by default. */
export const CLUB_WEEK_COPY_CHECKED_FEATURE = 'club_week_copy_checked' as const;

/** May the club's week be copied to this trainee? With the switch off: always, as before. A failed read of the check itself throws. */
export async function clubWeekOffered(db: ReturnType<typeof createServerClient>, athleteId: string): Promise<boolean> {
  if (!(await clubSwitchOn(CLUB_WEEK_COPY_CHECKED_FEATURE, db))) return true;
  return !(await u21Among(db, [athleteId])).has(athleteId);
}
