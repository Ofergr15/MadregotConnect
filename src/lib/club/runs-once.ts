import type { createServerClient } from '@/lib/supabase/server';
import { clubSwitchOn } from '@/lib/features/club-switch';

/**
 * Switch `club_runs_once`: one run that arrived from both Garmin and Strava counts once in the club's numbers
 * (lib/club-numbers/server) and in the km of the club's week (lib/club/summary), by the rule the other screens have
 * (lib/academy/twins). It is asked among the counted runs only: a run must not give way to a recording of another kind,
 * or of no distance, that these sums leave out. Off = every recording counts, as before.
 */
export const runsOnceOn = (db: ReturnType<typeof createServerClient>) => clubSwitchOn('club_runs_once', db);
