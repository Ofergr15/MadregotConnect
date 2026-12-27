import type { createServerClient } from '@/lib/supabase/server';
import { resolveClubScope, type FeatureKey } from '@/lib/features/flags';
import { readClubEnablementRows } from '@/lib/features/server';

/** A switch for the whole club: only its club row counts. Not read = as it is by default (off). */
export async function clubSwitchOn(feature: FeatureKey, db: ReturnType<typeof createServerClient>): Promise<boolean> {
  try {
    return resolveClubScope(feature, (await readClubEnablementRows([feature], db)).rows ?? []);
  } catch {
    return resolveClubScope(feature, []);
  }
}
