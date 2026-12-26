import { u21Among } from '@/lib/academy/u21';
import { isFeatureEnabled } from '@/lib/features/server';
import { createServerClient } from '@/lib/supabase/server';

/**
 * The messages that were missing when somebody else changed a member's thing (E-05, E-08, A-05, R23-01), behind one
 * switch that is off until the owner turns it on. Asked for the member the change is about, also when the message goes to
 * their coach. An unread switch is "off": a message that was not sent can still be, one that went out cannot come back.
 * Never about somebody under 21, nor to them (lib/academy/u21: marked so, or by their role). Who is under 21 not read = none.
 */
export async function changeMessagesOn(athleteId: string, db: NonNullable<Parameters<typeof isFeatureEnabled>[2]> = createServerClient()): Promise<boolean> {
  try {
    return (await isFeatureEnabled('member_change_messages', athleteId, db)) && !(await u21Among(db as never, [athleteId])).size;
  } catch {
    return false;
  }
}
