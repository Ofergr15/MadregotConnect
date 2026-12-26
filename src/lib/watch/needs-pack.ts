import type { createServerClient } from '@/lib/supabase/server';
import { clubSwitchOn } from '@/lib/features/club-switch';

/**
 * A runner with no pack, and the week that would go to their watch is the club's: whose paces are theirs is not known, and
 * a published week leaves them out (clubPaceGroupOf). Switch `watch_week_needs_pack`; off = pack 2's week, as before.
 * A week written for them is theirs with or without a pack.
 */
export async function needsPack(db: ReturnType<typeof createServerClient>, runner: { group_id?: string | null } | null | undefined, kind: string | null): Promise<boolean> {
  return kind === 'club' && !!runner && !runner.group_id && clubSwitchOn('watch_week_needs_pack', db);
}
