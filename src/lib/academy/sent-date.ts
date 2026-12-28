import { featureKnown, featureOnForAnyone } from '@/lib/features/server';
import type { createServerClient } from '@/lib/supabase/server';

type Db = ReturnType<typeof createServerClient>;

/**
 * `watch_sent_date` for the trainee's home, which every trainee opens many times a day: the switch is of words only, so what was read is good for a
 * minute on this server, and while nobody has it on it is asked once a minute for all of them. Not read = off, and asked again the next time.
 */
const MINUTE = 60_000;
const fresh = (at: number | undefined) => at !== undefined && Date.now() >= at && Date.now() - at < MINUTE;
let nobodyAt: number | undefined;
const known = new Map<string, { on: boolean; at: number }>();
export const forgetSentDate = (): void => { nobodyAt = undefined; known.clear(); };

export async function sentDateOn(db: Db, athleteId: string): Promise<boolean> {
  if (fresh(nobodyAt)) return false;
  const had = known.get(athleteId);
  if (had && fresh(had.at)) return had.on;
  try {
    const anyone = await featureOnForAnyone('watch_sent_date', db);
    if (anyone === null) return false;
    if (!anyone) { nobodyAt = Date.now(); return false; }
    const on = await featureKnown('watch_sent_date', athleteId, db);
    if (on === null) return false;
    known.set(athleteId, { on, at: Date.now() });
    return on;
  } catch { return false; }
}
