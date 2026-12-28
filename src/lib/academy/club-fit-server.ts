import { isFeatureEnabled } from '@/lib/features/server';
import type { createServerClient } from '@/lib/supabase/server';

/** `book_club_to_trainee` for this coach. Not read = off. */
export async function clubFitOn(db: ReturnType<typeof createServerClient>, athleteId: string | null | undefined): Promise<boolean> {
  if (!athleteId) return false;
  try { return (await isFeatureEnabled('book_club_to_trainee', athleteId, db)) === true; } catch { return false; }
}
