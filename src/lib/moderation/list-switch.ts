import type { createServerClient } from '@/lib/supabase/server';
import { clubSwitchOn } from '@/lib/features/club-switch';

/**
 * Do reports of chat messages go to the staff's list of reports? Only once the club has the app's screen for that list
 * (`native_chat_reports_list`): until then the report route refuses them, and the app sends them to the feedback queue, which the staff do see.
 */
export async function chatReportsGoToList(db: ReturnType<typeof createServerClient>): Promise<boolean> {
  const [list, screen] = await Promise.all([clubSwitchOn('chat_reports_in_list', db), clubSwitchOn('native_chat_reports_list', db)]);
  return list && screen;
}
